// 백업 만들기, 읽기, 합치기, GitHub 저장. 소설 본문은 절대 넣지 않는다.
import { ENCODINGS } from './core.js';

const byId = (a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
const cleanMark = m => ({ id: m.id, pos: m.pos, memo: m.memo, at: m.at, upd: m.upd, del: !!m.del });
const cleanBook = b => ({
  id: b.id, title: b.title, encoding: b.encoding, length: b.length, pos: b.pos, pct: b.pct, posAt: b.posAt,
  marks: b.marks.map(cleanMark).sort(byId),
});

export const makeBackup = (books, settings) =>
  JSON.stringify({ app: 'txt-reader', version: 1, settings, books: books.map(cleanBook).sort(byId) });

export function parseBackup(json) {
  const bad = () => new Error('백업 파일이 손상되었거나 이 앱의 백업 파일이 아니에요.');
  let d;
  try { d = JSON.parse(json); } catch { throw bad(); }
  if (d?.app !== 'txt-reader' || !Array.isArray(d.books)) throw bad();
  if (d.version !== 1) throw new Error('더 새로운 버전의 앱에서 만든 백업 파일이에요.');
  const num = (...v) => v.every(x => Number.isFinite(x) && x >= 0);
  const str = (...v) => v.every(x => typeof x === 'string');
  for (const b of d.books) {
    if (!b || !/^[0-9a-f]{64}$/.test(b.id) || !str(b.title) || !Object.hasOwn(ENCODINGS, b.encoding) ||
        !num(b.length, b.pos, b.pct, b.posAt) || !Array.isArray(b.marks)) throw bad();
    for (const m of b.marks) if (!m || !str(m.id, m.memo) || !num(m.pos, m.at, m.upd)) throw bad();
  }
  const settings = d.settings && typeof d.settings === 'object' ? d.settings : {};
  return { settings, books: d.books.map(cleanBook) };
}

/**
 * fresh: 새로 설치한 앱을 연결하는 상황. 방금 추가한 책은 예전 위치를 따른다.
 * revive: 사용자가 파일로 복원하는 상황. 지웠던 책갈피도 되살린다.
 */
export function mergeBooks(local, remote, { fresh = false, revive = false, now = Date.now() } = {}) {
  const out = new Map(local.map(b => [b.id, b]));
  for (const r of remote) {
    const l = out.get(r.id);
    if (!l) { out.set(r.id, { ...r, hasFile: false, addedAt: 0, readAt: r.posAt }); continue; }
    const useRemote = r.posAt > l.posAt || (fresh && l.addedAt > r.posAt && r.pos > l.pos) ||
      (revive && !l.hasFile && r.pos > l.pos);
    const place = useRemote ? { encoding: r.encoding, length: r.length, pos: r.pos, pct: r.pct, posAt: r.posAt } : {};
    const marks = new Map(l.marks.map(m => [m.id, m]));
    for (const m of r.marks) {
      const mine = marks.get(m.id);
      if (revive && mine?.del && !m.del) marks.set(m.id, { ...m, upd: now });
      else if (!mine || m.upd > mine.upd) marks.set(m.id, m);
    }
    out.set(r.id, { ...l, ...place, marks: [...marks.values()] });
  }
  return [...out.values()];
}

export function toBase64(s) {
  let bin = '';
  for (const b of new TextEncoder().encode(s)) bin += String.fromCharCode(b);
  return btoa(bin);
}
export const fromBase64 = s =>
  new TextDecoder().decode(Uint8Array.from(atob(s.replace(/\s/g, '')), c => c.charCodeAt(0)));

const FILE = 'txt-reader-backup.json';

export class GitHubBackup {
  constructor({ repo, token, fetch: f = (...a) => fetch(...a) }) {
    this.base = 'https://api.github.com/repos/' + repo.split('/').map(encodeURIComponent).join('/');
    this.token = token;
    this.fetch = f;
  }

  async call(method, path, body, allowed = []) {
    let res;
    const stop = new AbortController();
    const timer = setTimeout(() => stop.abort(), 20000);
    try {
      res = await this.fetch(this.base + path, {
        method, cache: 'no-store', signal: stop.signal,
        headers: { Authorization: 'Bearer ' + this.token, Accept: 'application/vnd.github+json' },
        body: body && JSON.stringify(body),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok || allowed.includes(res.status)) return { status: res.status, data };
    } catch {
      throw Object.assign(new Error('인터넷에 연결되면 다시 백업할게요.'), { offline: true });
    } finally { clearTimeout(timer); }
    if (res.status === 401) throw new Error('토큰이 만료되었거나 올바르지 않아요. 다시 연결해 주세요.');
    if (res.status === 404) throw new Error('저장소를 찾을 수 없어요. 이름과 토큰에 허용한 저장소를 확인해 주세요.');
    if (res.status === 403) throw new Error('저장할 권한이 없어요. 토큰의 Contents 권한이 Read and write인지 확인해 주세요.');
    throw new Error(`GitHub에 저장하지 못했어요. (오류 ${res.status})`);
  }

  /** merge(원격 백업 또는 null)는 합친 결과를 백업 문자열로 돌려준다 */
  async sync(merge) {
    const repo = await this.call('GET', '');
    if (repo.data.private !== true) throw new Error('공개 저장소에는 백업하지 않아요. 비공개(Private) 저장소로 연결해 주세요.');
    for (let attempt = 0; attempt < 3; attempt++) {
      const got = await this.call('GET', '/contents/' + FILE, null, [404]);
      let old = null;
      if (got.status !== 404) {
        if (got.data.encoding !== 'base64') throw new Error('백업 파일이 너무 커서 읽지 못했어요.');
        old = fromBase64(got.data.content);
      }
      const next = merge(old === null ? null : parseBackup(old));
      if (next === old) return;
      const put = await this.call('PUT', '/contents/' + FILE,
        { message: 'backup', content: toBase64(next), ...(got.data.sha && { sha: got.data.sha }) }, [409, 422]);
      if (put.status < 300) return;
    }
    throw new Error('다른 곳에서 동시에 백업 중이에요. 잠시 뒤 다시 시도할게요.');
  }
}
