import * as core from './core.js';
import * as db from './db.js';
import { Pager } from './reader.js';
import { makeBackup, parseBackup, mergeBooks, placeOf, GitHubBackup } from './backup.js';

const $ = id => document.getElementById(id);
const el = (tag, props = {}, ...kids) => {
  const e = Object.assign(document.createElement(tag), props);
  e.append(...kids);
  return e;
};
const pctText = p => (p >= 100 ? '100' : (Math.floor(p * 10) / 10).toFixed(1)) + '%';

const books = new Map();
let settings = { size: 19, leading: 1.8, margin: 24, font: 'serif', bold: false, italic: false, theme: 'light', flip: 'book', upd: 0 };
let book = null, text = '', toc = [];
const pager = new Pager($('view'), $('text'));

// ---------- 알림과 확인 창
let toastTimer;
function toast(message, label, action) {
  const [span, button] = $('toast').children;
  span.textContent = message;
  button.hidden = !label;
  button.textContent = label || '';
  button.onclick = () => { $('toast').hidden = true; action?.(); };
  $('toast').hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { $('toast').hidden = true; }, label ? 5000 : 3500);
}

/** 결과: null(취소) | {button:'ok'|'extra', value} */
function ask({ title, body = '', memo, ok = '확인', extra, danger, info }) {
  const d = $('dialog');
  const [h, p, area, actions] = d.children;
  const [cancel, extraBtn, okBtn] = actions.children;
  h.textContent = title;
  p.textContent = body; p.hidden = !body;
  area.hidden = memo === undefined; area.value = memo ?? '';
  okBtn.textContent = ok; okBtn.classList.toggle('danger', !!danger);
  cancel.hidden = !!info;
  extraBtn.hidden = !extra; extraBtn.textContent = extra || ''; extraBtn.classList.add('danger');
  d.showModal();
  return new Promise(done => {
    const finish = v => { d.oncancel = null; d.close(); done(v); };
    cancel.onclick = () => finish(null);
    d.oncancel = e => { e.preventDefault(); finish(null); };
    okBtn.onclick = () => finish({ button: 'ok', value: area.value.trim() });
    extraBtn.onclick = () => finish({ button: 'extra' });
  });
}
const failed = e => toast(e?.name === 'QuotaExceededError'
  ? '저장 공간이 부족해서 저장하지 못했어요.' : e?.message || '문제가 생겨 저장하지 못했어요.');

// ---------- 저장과 자동 백업
let link = null;            // { repo, token, books: 소설 원본도 보관할지 }
let cloud = new Set();      // GitHub에 원본이 있는 책 id
let drop = new Set();       // GitHub에서 지워야 할 책 id
let held = new Set();       // 다른 기기에서 보관을 지워 다시 올리지 않을 책 id
let sync = { dirty: false, last: 0, error: '' };
let seen = 0, openedAt = 0, pulledAt = 0;
let rev = 0, syncing = null, syncTimer, syncAt = Infinity;

const saveBook = b => db.putBook(b).catch(failed);
const saveSync = () => db.setKv('sync', sync).catch(() => {});

function changed(delay) {
  rev++;
  if (!sync.dirty) { sync.dirty = true; saveSync(); }
  schedule(delay);
}
function schedule(delay) {
  if (!link) return;
  const at = Date.now() + delay;
  if (at >= syncAt) return;
  clearTimeout(syncTimer);
  syncAt = at;
  syncTimer = setTimeout(() => runSync().catch(() => {}), delay);
}
const SOON = 5000, LATER = 60000, RETRY = 5 * 60000;

/** 다른 기기의 새 기록을 가져온다. 앱을 열거나 다시 볼 때 부른다 */
function pull() {
  if (!link || Date.now() - pulledAt < 15000) return;
  pulledAt = Date.now();
  runSync({ full: true }).catch(() => { pulledAt = 0; });
}

function applyMerge(remote, opts) {
  const here = book, theirs = here && remote.books.find(b => b.id === here.id);
  const place = here ? placeOf(here, theirs, seen, Date.now() - openedAt < 20000) : 'mine';
  const from = here?.pos, encoding = here?.encoding;
  // 열자마자 넘긴 몇 쪽보다 다른 기기에서 읽던 자리가 먼저다
  if (place === 'theirs') here.posAt = Math.min(here.posAt, theirs.posAt - 1);
  for (const m of mergeBooks([...books.values()], remote.books, opts)) {
    const mine = books.get(m.id);
    if (mine) Object.assign(mine, m); else books.set(m.id, m);
    saveBook(books.get(m.id));
  }
  // 글자 크기 등은 기기마다 다를 수 있어 처음 연결하거나 복원할 때만 가져온다
  if (opts.fresh && (remote.settings.upd || 0) > settings.upd) {
    settings = cleanSettings(remote.settings);
    db.setKv('settings', settings).catch(() => {});
    applyLook();
  }
  if (!here) return;
  if (here.encoding !== encoding) openBook(here);
  else if (place === 'theirs') {
    relayout();
    toast('다른 기기에서 읽던 자리로 옮겼어요.', '되돌리기', () => { if (book === here) jump(from); });
  } else if (place === 'ask') {
    toast(`다른 기기에서는 ${pctText(theirs.pct)}까지 읽었어요.`, '그 자리로', () => { if (book === here) jump(theirs.pos); });
  }
}

async function runSync(opts = {}, using = link) {
  while (syncing) await syncing.catch(() => {});
  if (!using) return;
  clearTimeout(syncTimer);
  syncAt = Infinity;
  syncing = (async () => {
    let sent;
    try {
      const hub = new GitHubBackup(using);
      await hub.sync(remote => {
        if (remote) applyMerge(remote, opts);
        sent = rev;
        if (book) seen = book.posAt;
        // 기기마다 설정이 달라도 여는 것만으로 백업이 바뀌지 않게 한다
        return makeBackup([...books.values()], (remote?.settings.upd || 0) > settings.upd ? remote.settings : settings);
      });
      const done = { dirty: sent !== rev, last: Date.now(), error: '' };
      sync.last = done.last;
      await syncFiles(hub, using, opts.full);
      sync = { ...done, dirty: sent !== rev };
    } catch (e) {
      // 보낼 것이 없는데 인터넷만 끊긴 것은 문제로 알리지 않는다
      if (!e.offline || sync.dirty) Object.assign(sync, { error: e.message, dirty: true });
      throw e;
    } finally {
      saveSync();
      showBackupState();
      if (!$('library').hidden) showLibrary();
    }
  })();
  try { await syncing; } finally {
    syncing = null;
    if (sync.dirty) schedule(sync.error ? RETRY : LATER);
  }
}
const saveCloud = () => db.setKv('cloud', { ids: [...cloud], drop: [...drop], held: [...held] }).catch(() => {});

/** 기록 백업이 끝난 뒤 소설 원본을 맞춘다. 켜지 않았으면 올리지 않는다 */
async function syncFiles(hub, using, full) {
  if (full) {
    const listed = new Set(Object.keys(await hub.listBooks()).filter(id => !drop.has(id)));
    for (const id of cloud) if (!listed.has(id)) held.add(id);
    for (const id of listed) held.delete(id);
    cloud = listed;
    saveCloud();
  }
  for (const id of [...drop]) {
    if (using.off) return;
    await hub.deleteBook(id);
    drop.delete(id);
    saveCloud();
  }
  for (const b of [...books.values()]) {
    if (using.off || !using.books) return;
    if (!b.hasFile || cloud.has(b.id) || held.has(b.id)) continue;
    const bytes = await db.getFile(b.id);
    if (!bytes) continue;
    await hub.putBook(b.id, new Uint8Array(bytes));
    if (using.off) return;
    // 올리는 사이에 지운 책이면 다시 지우도록 남겨 둔다
    if (books.get(b.id).hasFile) cloud.add(b.id); else { drop.add(b.id); schedule(SOON); }
    saveCloud();
  }
}
addEventListener('online', pull);
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') {
    if (book) { seen = book.posAt; openedAt = Date.now(); }
    pull();
  } else if (sync.dirty && link) runSync().catch(() => {});
});

function showBackupState() {
  const box = $('backup-state');
  box.hidden = !(link && sync.error);
  box.textContent = '자동 백업이 되지 않았어요. ' + sync.error;
}

// ---------- 책장
function showLibrary() {
  $('reader').hidden = true;
  $('library').hidden = false;
  // 아이패드 사파리는 자신을 맥이라고 알린다
  const ios = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  $('install-hint').hidden = !ios || navigator.standalone === true;
  showBackupState();
  const list = [...books.values()].filter(b => b.hasFile).sort((a, b) => (b.readAt || b.addedAt) - (a.readAt || a.addedAt));
  const away = [...cloud].filter(id => link && !books.get(id)?.hasFile)
    .map(id => books.get(id) || { id, title: '제목을 알 수 없는 책', pct: 0, marks: [] })
    .sort((a, b) => a.title.localeCompare(b.title, 'ko'));
  $('empty').hidden = list.length + away.length > 0;
  $('cloud-title').hidden = !away.length;
  $('cloud-books').replaceChildren(...away.map(b => el('li', {},
    el('button', { className: 'open', disabled: receiving.has(b.id), onclick: () => receive(b) },
      el('b', { textContent: b.title }),
      el('small', { textContent: receiving.has(b.id) ? '받는 중' : ['눌러서 받기', b.pct && pctText(b.pct)].filter(Boolean).join(' · ') })),
    el('button', { className: 'more', textContent: '관리', ariaLabel: b.title + ' 관리', onclick: () => manage(b) }))));
  $('books').replaceChildren(...list.map(b => el('li', {},
    el('button', { className: 'open', onclick: () => openBook(b) },
      el('b', { textContent: b.title }),
      el('small', { textContent: (b.pct ? pctText(b.pct) : '아직 읽지 않음') + (link?.books ? (cloud.has(b.id) ? ' · GitHub에 보관됨' : held.has(b.id) ? ' · 이 기기에만 있음' : ' · 보관 대기 중') : '') }),
      Object.assign(el('progress', { max: 100, value: b.pct }), { ariaHidden: 'true' })),
    el('button', { className: 'more', textContent: '관리', ariaLabel: b.title + ' 관리', onclick: () => manage(b) }))));
}

const sha256 = async buf => [...new Uint8Array(await crypto.subtle.digest('SHA-256', buf))].map(x => x.toString(16).padStart(2, '0')).join('');

/** 본문을 확인하고 예전 기록이 있으면 이어서 저장한다 */
async function storeBook(id, buf, title) {
  const old = books.get(id), bytes = new Uint8Array(buf);
  const encoding = old?.posAt ? old.encoding : core.detectEncoding(bytes);
  const body = core.decode(bytes, encoding);
  if (!body.trim()) throw new Error('읽을 내용이 없어요.');
  const b = {
    id, pos: 0, pct: 0, posAt: 0, marks: [], readAt: 0, ...old,
    title, encoding, length: body.length, addedAt: Date.now(), hasFile: true, gone: false,
  };
  await db.addFile(b, buf);
  books.set(id, b);
  drop.delete(id);
  held.delete(id);
  saveCloud();
  return b;
}

const receiving = new Set();
async function receive(b) {
  if (receiving.has(b.id) || !link) return;
  receiving.add(b.id);
  showLibrary();
  try {
    const buf = await new GitHubBackup(link).getBook(b.id);
    if (await sha256(buf) !== b.id) throw new Error('받은 파일이 원본과 달라요. 다시 시도해 주세요.');
    const got = await storeBook(b.id, buf, b.title);
    toast('책을 받았어요.', '바로 읽기', () => openBook(got));
  } catch (e) {
    failed(e.offline ? new Error('책을 받지 못했어요. 인터넷 연결을 확인해 주세요.') : e);
  } finally {
    receiving.delete(b.id);
    if (!$('library').hidden) showLibrary();
  }
}

async function addFiles(files) {
  let added = 0, revived = 0;
  const problems = [];
  for (const f of files) {
    try {
      const buf = await f.arrayBuffer(), bytes = new Uint8Array(buf);
      const head = String.fromCharCode(...bytes.subarray(0, 4));
      if (!bytes.length) throw new Error('빈 파일이에요.');
      if (head === '%PDF' || head.startsWith('PK\x03\x04')) throw new Error('txt 파일이 아니에요.');
      const id = await sha256(buf);
      const old = books.get(id);
      if (old?.hasFile) { problems.push(`${f.name}: 이미 책장에 있어요.`); continue; }
      await storeBook(id, buf, f.name.replace(/\.txt$/i, '').normalize('NFC'));
      added++;
      if (old && (old.pos || old.marks.some(m => !m.del))) revived++;
    } catch (e) {
      problems.push(`${f.name}: ${e?.name === 'QuotaExceededError' ? '저장 공간이 부족해요.' : e?.message || '파일을 읽지 못했어요.'}`);
    }
  }
  if (added) { changed(SOON); navigator.storage?.persist?.().catch(() => {}); }
  showLibrary();
  if (problems.length) await ask({ title: '추가하지 못한 파일이 있어요', body: problems.join('\n'), info: true });
  else if (added) toast(`${added}권을 추가했어요.` + (revived ? ' 예전 기록도 이어졌어요.' : ''));
}
$('add').onclick = () => $('file').click();
$('file').onchange = async e => {
  const files = [...e.target.files];
  e.target.value = '';
  if (!files.length) return;
  $('add').disabled = true;
  $('add').textContent = '추가하는 중';
  try { await addFiles(files); } finally { $('add').disabled = false; $('add').textContent = '책 추가'; }
};

function manage(b) {
  const stored = !!link && cloud.has(b.id);
  sheet(b.title, body => {
    if (b.hasFile) body.append(el('h3', { textContent: '글자가 깨져 보이면' }), el('p', { className: 'soft', textContent: '글자 형식을 바꿔 보세요. 아래에 첫 부분이 미리 보입니다.' }));
    const sample = el('p');
    const preview = async enc => {
      const bytes = await db.getFile(b.id);
      const s = core.decode(new Uint8Array(bytes).subarray(0, 2000), enc);
      sample.textContent = s.trim().slice(0, 120);
    };
    const rows = Object.entries(core.ENCODINGS).map(([enc, name]) => {
      const r = el('button', { className: 'row', textContent: name, ariaCurrent: String(enc === b.encoding) });
      r.onclick = async () => {
        try {
          const length = core.decode(new Uint8Array(await db.getFile(b.id)), enc).length;
          const k = length / (b.length || 1);
          Object.assign(b, { encoding: enc, length, pos: Math.floor(b.pos * k), posAt: Date.now() });
          b.marks = b.marks.map(m => ({ ...m, pos: Math.floor(m.pos * k), upd: Date.now() }));
          saveBook(b);
          changed(SOON);
          rows.forEach(x => { x.ariaCurrent = String(x === r); });
          await preview(enc);
        } catch (e) { failed(e); }
      };
      return r;
    });
    if (b.hasFile) body.append(...rows, sample);
    if (b.hasFile && stored) body.append(
      el('h3', { textContent: '저장 공간 비우기' }),
      el('p', { className: 'soft', textContent: '읽던 위치와 메모는 그대로 두고 소설 파일만 이 기기에서 내립니다. 책장에서 언제든 다시 받을 수 있습니다.' }),
      el('button', {
        className: 'row', textContent: '이 기기에서만 내리기', onclick: async () => {
          const off = { ...b, hasFile: false };
          try { await db.removeFile(off); } catch (e) { failed(e); return; }
          books.set(b.id, off);
          closeSheet();
          showLibrary();
        },
      }));
    body.append(el('h3', { textContent: '책 삭제' }), el('button', {
      className: 'danger row', textContent: '이 책 삭제', onclick: async () => {
        const n = b.marks.filter(m => !m.del).length;
        const yes = await ask({
          title: '이 책을 삭제할까요?', ok: '삭제', danger: true,
          body: `${b.title}\n\n읽던 위치${n ? `, 책갈피 ${n}개와 메모` : ''}도 함께 삭제됩니다. ` + (stored ? 'GitHub에 보관한 소설 파일도 삭제됩니다. 단, GitHub 저장소의 변경 기록과 다른 기기에 받아 둔 책은 남습니다.' : '앱 밖에 있는 원본 파일은 그대로 남습니다.'),
        });
        if (!yes) return;
        const now = Date.now();
        const gone = { encoding: 'utf-8', length: 0, addedAt: 0, ...b, hasFile: false, gone: true, pos: 0, pct: 0, posAt: now, readAt: 0, marks: b.marks.map(m => ({ ...m, memo: '', del: true, upd: now })) };
        try { await db.removeFile(gone); } catch (e) { failed(e); return; }
        books.set(b.id, gone);
        if (stored) { drop.add(b.id); cloud.delete(b.id); saveCloud(); }
        changed(SOON);
        closeSheet();
        showLibrary();
      },
    }));
    if (b.hasFile) preview(b.encoding).catch(failed);
  });
}

// ---------- 읽기
async function openBook(b) {
  try {
    const bytes = await db.getFile(b.id);
    if (!bytes) throw new Error('책 파일을 찾을 수 없어요. 다시 추가해 주세요.');
    text = core.decode(new Uint8Array(bytes), b.encoding);
  } catch (e) { showLibrary(); failed(e); return; }
  book = b;
  seen = b.posAt;
  openedAt = Date.now();
  toc = core.findToc(text);
  b.readAt = Date.now();
  saveBook(b);
  db.setKv('last', b.id).catch(() => {});
  $('library').hidden = true;
  $('reader').hidden = false;
  $('menu').hidden = true;
  $('book-title').textContent = b.title;
  pager.load(text, toc);
  relayout();
  pull();
}

function relayout() {
  if (!book || $('reader').hidden || !pager.view.clientWidth) return;
  pager.layout(settings.size, settings.margin);
  pager.goto(Math.min(book.pos, Math.max(0, text.length - 1)));
  refresh();
}
const pageMark = () => {
  const { start, end } = pager;
  return book.marks.find(m => !m.del && m.pos >= start && m.pos < end);
};
const chapterAt = pos => toc[core.lastAtOrBefore(toc, pos, 'pos')]?.title || '';
const pctAt = pos => pager.atEnd ? 100 : (pos / text.length) * 100;

function refresh() {
  const start = pager.start, pct = pctAt(start), marked = !!pageMark();
  $('percent').textContent = pctText(pct);
  $('ribbon').hidden = !marked;
  $('toggle-mark').textContent = marked ? '책갈피 열기' : '책갈피 꽂기';
  $('slider').value = pct * 10;
  $('where').textContent = [chapterAt(start), pctText(pct)].filter(Boolean).join(' · ');
}
function moved() {
  const pos = pager.start;
  Object.assign(book, { pos, pct: pctAt(pos), posAt: Date.now(), readAt: Date.now() });
  saveBook(book);
  changed(LATER);
  refresh();
}
function jump(pos) {
  closeSheet();
  $('menu').hidden = true;
  pager.goto(pos);
  moved();
}
const still = matchMedia('(prefers-reduced-motion: reduce)');
const effectFor = axis => still.matches || settings.flip === 'none' ? '' : settings.flip === 'book' && axis === 'x' ? 'book' : axis;
const noMore = dir => toast(dir > 0 ? '마지막 쪽이에요.' : '첫 쪽이에요.');
function turn(dir, axis = 'x') {
  if (!$('menu').hidden) { $('menu').hidden = true; return; }
  if (pager.turn(dir, effectFor(axis))) moved(); else noMore(dir);
}

// 손가락이 움직이는 동안 종이가 따라온다. dir: 잡은 방향, held: 종이를 실제로 잡았는지
let down = null;
const SLOP = 8;
function letGo() {
  if (down?.held) pager.release(false);
  down = null;
}
$('view').addEventListener('pointerdown', e => {
  letGo();
  if (!e.isPrimary) return;
  down = { x: e.clientX, y: e.clientY, axis: '', dir: 0, held: false, trail: [] };
  // 넘기는 중에 글이 새로 그려져도 손가락을 놓치지 않게 한다
  try { $('view').setPointerCapture(e.pointerId); } catch { /* 이미 뗀 손가락 */ }
});
$('view').addEventListener('pointercancel', e => { if (e.isPrimary) letGo(); });
const farOf = e => down.axis === 'x' ? e.clientX - down.x : e.clientY - down.y;
$('view').addEventListener('pointermove', e => {
  if (!down || !e.isPrimary) return;
  if (!down.axis) {
    const dx = e.clientX - down.x, dy = e.clientY - down.y;
    if (Math.hypot(dx, dy) <= SLOP) return;
    down.axis = Math.abs(dx) > Math.abs(dy) ? 'x' : 'y';
  }
  const far = farOf(e), effect = effectFor(down.axis);
  down.trail = [...down.trail.filter(p => e.timeStamp - p.t < 100), { t: e.timeStamp, far }];
  if (!effect || !$('menu').hidden) return;
  const dir = far < 0 ? 1 : -1;
  if (dir !== down.dir && Math.abs(far) > SLOP) {
    down.dir = dir;
    // 반대로 되밀면 pager가 잡았던 쪽을 제자리에 두고 다른 쪽을 잡는다
    pager.settle();
    down.held = pager.grab(dir, effect);
  }
  if (down.held) pager.follow(dir === down.dir ? Math.abs(far) - SLOP : 0);
});
$('view').addEventListener('pointerup', e => {
  if (!down || !e.isPrimary) return;
  if (down.axis) {
    const far = farOf(e), first = down.trail[0], took = e.timeStamp - (first?.t ?? 0);
    const { held, axis } = down, dir = held ? down.dir : far < 0 ? 1 : -1;
    down = null;
    // 넘기려던 방향으로 간 거리(px)와 빠르기(px/ms). 멈췄다 떼면 빠르기는 0에 가깝다
    const gone = -dir * far, speed = first && took > 0 ? -dir * (far - first.far) / took : 0;
    if (!held) { if (gone > 40) turn(dir, axis); return; }
    if (pager.release(speed > -.2 && (gone > 80 || (gone > 20 && speed > .2)))) moved();
    return;
  }
  down = null;
  const x = e.clientX / innerWidth;
  if (x < 0.3) turn(-1);
  else if (x > 0.7) turn(1);
  else $('menu').hidden = !$('menu').hidden;
});
addEventListener('keydown', e => {
  if (e.key === 'Escape' && !$('dialog').open && !$('sheet').hidden) return closeSheet();
  if ($('reader').hidden || !$('sheet').hidden || $('dialog').open || e.target.matches('input,button')) return;
  if (['ArrowRight', 'PageDown', ' '].includes(e.key)) turn(1);
  else if (['ArrowLeft', 'PageUp'].includes(e.key)) turn(-1);
  else if (e.key === 'ArrowDown') turn(1, 'y');
  else if (e.key === 'ArrowUp') turn(-1, 'y');
  else if (e.key === 'Enter') $('menu').hidden = !$('menu').hidden;
});
let sizeTimer;
new ResizeObserver(() => { clearTimeout(sizeTimer); sizeTimer = setTimeout(relayout, 80); }).observe($('view'));

$('to-library').onclick = () => { book = null; text = ''; toc = []; showLibrary(); if (sync.dirty) schedule(1000); };
$('slider').oninput = e => {
  const pos = Math.floor(e.target.value / 1000 * text.length);
  $('where').textContent = [chapterAt(pos), pctText(e.target.value / 10)].filter(Boolean).join(' · ');
};
$('slider').onchange = e => {
  pager.goto(Math.min(text.length - 1, Math.floor(e.target.value / 1000 * text.length)));
  moved();
};

// ---------- 창
function sheet(title, fill) {
  $('sheet-title').textContent = title;
  $('sheet-body').replaceChildren();
  $('sheet-body').onchange = $('sheet-body').onclick = null;
  $('sheet').hidden = false;
  $('sheet-body').scrollTop = 0;
  fill($('sheet-body'));
}
function closeSheet() {
  $('sheet').hidden = true;
  $('sheet-body').replaceChildren();
}
$('close-sheet').onclick = () => { closeSheet(); if (!book) showLibrary(); };
// 넓은 화면에서는 창 바깥을 눌러도 닫힌다
$('sheet').onclick = e => { if (e.target === $('sheet')) $('close-sheet').click(); };

$('open-toc').onclick = () => sheet('목차', body => {
  if (!toc.length) {
    body.append(el('p', { textContent: '이 파일에서는 "제1화", "1장" 같은 제목을 찾지 못했어요. 메뉴의 막대를 움직이면 원하는 위치로 갈 수 있습니다.' }));
    return;
  }
  const now = core.lastAtOrBefore(toc, pager.start, 'pos');
  body.append(...toc.map((t, i) => el('button', { className: 'row', textContent: t.title, ariaCurrent: String(i === now), onclick: () => jump(t.pos) })));
  body.children[now]?.scrollIntoView({ block: 'center' });
});

$('open-search').onclick = () => sheet('검색', body => {
  const input = el('input', { type: 'search', placeholder: '찾을 말', ariaLabel: '찾을 말', enterKeyHint: 'search', autocomplete: 'off' });
  const out = el('div');
  const go = () => {
    const q = input.value.trim();
    if (!q) return out.replaceChildren();
    const { hits, more } = core.search(text, q);
    out.replaceChildren(
      el('p', { className: 'soft', textContent: !hits.length ? '찾는 말이 없어요.' : more ? `앞에서부터 ${hits.length}곳만 보여드려요.` : `${hits.length}곳` }),
      ...hits.map(pos => {
        const flat = s => s.replace(/\s+/g, ' ');
        return el('button', { className: 'row', onclick: () => jump(pos) },
          flat(text.slice(Math.max(0, pos - 30), pos)),
          el('mark', { textContent: text.slice(pos, pos + q.length) }),
          flat(text.slice(pos + q.length, pos + q.length + 50)),
          el('small', { textContent: pctText(pos / text.length * 100) }));
      }));
  };
  input.onkeydown = e => { if (e.key === 'Enter' && !e.isComposing) { input.blur(); go(); } };
  input.onchange = go;
  body.append(input, out);
  input.focus();
});

// ---------- 책갈피
function markChanged() { saveBook(book); changed(SOON); refresh(); }
async function editMark(m, after) {
  const r = await ask({ title: '책갈피 메모', body: core.excerpt(text, m.pos), memo: m.memo, ok: '저장', extra: '책갈피 삭제' });
  if (!r) return;
  if (r.button === 'extra') return deleteMark(m, after);
  Object.assign(m, { memo: r.value, upd: Date.now() });
  markChanged();
  after?.();
}
async function deleteMark(m, after) {
  if (m.memo && !await ask({ title: '책갈피를 삭제할까요?', body: '메모도 함께 삭제됩니다.\n\n' + m.memo, ok: '삭제', danger: true })) return;
  Object.assign(m, { memo: '', del: true, upd: Date.now() });
  markChanged();
  after?.();
}
// 합치기가 책갈피 객체를 바꿀 수 있으므로 항상 id로 다시 찾는다
const withMark = (id, fn) => { const m = book?.marks.find(x => x.id === id); if (m) fn(m); };

$('toggle-mark').onclick = () => {
  const old = pageMark();
  if (old) return editMark(old);
  const now = Date.now();
  const m = { id: crypto.randomUUID(), pos: pager.start, memo: '', at: now, upd: now, del: false };
  book.marks.push(m);
  markChanged();
  $('menu').hidden = true;
  toast('책갈피를 꽂았어요.', '메모 추가', () => withMark(m.id, x => editMark(x)));
};

const showMarks = () => sheet('책갈피', body => {
  const list = book.marks.filter(m => !m.del).sort((a, b) => a.pos - b.pos);
  if (!list.length) body.append(el('p', { textContent: '아직 책갈피가 없어요. 읽는 화면 가운데를 누르고 "책갈피 꽂기"를 눌러 보세요.' }));
  body.append(...list.map(m => {
    const box = el('div', { className: 'mark' }, el('button', { className: 'row', onclick: () => jump(m.pos) },
      core.excerpt(text, m.pos) || '(빈 줄)', el('small', { textContent: [pctText(m.pos / text.length * 100), chapterAt(m.pos)].filter(Boolean).join(' · ') })));
    if (m.memo) box.append(el('p', { className: 'memo', textContent: m.memo }));
    box.append(
      el('button', { textContent: m.memo ? '메모 수정' : '메모 추가', onclick: () => withMark(m.id, x => editMark(x, showMarks)) }),
      el('button', { textContent: '삭제', onclick: () => withMark(m.id, x => deleteMark(x, showMarks)) }));
    return box;
  }));
});
$('open-marks').onclick = showMarks;

// ---------- 설정
/** 설정값, 이름, 앱에 든 글꼴 이름(없으면 기기에 있는 글꼴). 모양은 style.css에 있다 */
const FONTS = [['serif', '기본 명조'], ['sans', '기본 고딕'], ['nanum-myeongjo', '나눔명조', 'NanumMyeongjoWeb'], ['gowun-batang', '고운바탕', 'GowunBatangWeb'],
  ['nanum-gothic', '나눔고딕', 'NanumGothicWeb'], ['gowun-dodum', '고운돋움', 'GowunDodumWeb'], ['nanum-pen', '나눔손글씨 펜', 'NanumPenWeb']];
function cleanSettings(s) {
  const n = (v, lo, hi, d) => Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : d;
  const one = (v, list) => list.includes(v) ? v : list[0];
  return {
    size: n(s.size, 14, 34, 19), leading: n(s.leading, 1.3, 2.6, 1.8), margin: Math.round(n(s.margin, 8, 56, 24)),
    font: one(s.font, FONTS.map(f => f[0])), bold: s.bold === true, italic: s.italic === true, theme: one(s.theme, ['light', 'sepia', 'dark']), flip: one(s.flip, ['book', 'slide', 'none']), upd: n(s.upd, 0, Infinity, 0),
  };
}
function applyLook() {
  const root = document.documentElement;
  root.dataset.theme = settings.theme;
  root.dataset.font = settings.font;
  root.style.setProperty('--weight', settings.bold ? 700 : 400);
  root.style.setProperty('--slant', settings.italic ? 'italic' : 'normal');
  root.style.setProperty('--size', settings.size + 'px');
  root.style.setProperty('--leading', settings.leading);
  document.querySelector('meta[name=theme-color]').content = getComputedStyle(root).getPropertyValue('--paper').trim();
  relayout();
  // 글꼴이 늦게 준비되면 글자 폭이 달라지므로 쪽을 다시 나눈다
  const { font } = settings, face = FONTS.find(f => f[0] === font)[2], specs = [400, 700].map(w => `${w} 16px ${face}`);
  if (face && !specs.every(s => document.fonts.check(s, '가'))) {
    Promise.all(specs.map(s => document.fonts.load(s, '가'))).then(() => { if (settings.font === font) relayout(); })
      .catch(() => toast('글씨체를 불러오지 못했어요. 인터넷에 연결한 뒤 다시 골라 주세요.'));
  }
}
function setLook(patch) {
  settings = cleanSettings({ ...settings, ...patch, upd: Date.now() });
  db.setKv('settings', settings).catch(failed);
  changed(SOON);
  applyLook();
}
$('open-look').onclick = () => sheet('설정', body => {
  const range = (label, key, min, max, step) => {
    const i = el('input', { type: 'range', min, max, step });
    i.value = settings[key];
    i.onchange = () => setLook({ [key]: Number(i.value) });
    return el('label', { className: 'field' }, el('span', { textContent: label }), i);
  };
  const choice = (label, key, options) => {
    const bs = options.map(([v, name]) => el('button', {
      textContent: name, ariaPressed: String(settings[key] === v),
      onclick: e => { setLook({ [key]: v }); bs.forEach(b => { b.ariaPressed = String(b === e.currentTarget); }); },
    }));
    return el('div', { className: 'field' }, el('span', { textContent: label }), el('div', { className: 'choices' }, ...bs));
  };
  const toggle = (label, key) => el('button', {
    textContent: label, className: key, ariaPressed: String(settings[key]),
    onclick: e => { setLook({ [key]: !settings[key] }); e.currentTarget.ariaPressed = String(settings[key]); },
  });
  const fonts = choice('글씨체', 'font', FONTS);
  fonts.lastChild.classList.add('fonts');
  FONTS.forEach(([v], i) => { fonts.lastChild.children[i].dataset.face = v; });
  const sample = el('p', { textContent: core.excerpt(text, pager.start, 100) });
  sample.id = 'look-sample';
  const show = () => {
    sample.style.fontSize = settings.size + 'px';
    sample.style.lineHeight = settings.leading;
    const { fontFamily, fontWeight, fontStyle } = getComputedStyle($('text'));
    Object.assign(sample.style, { fontFamily, fontWeight, fontStyle });
    sample.style.paddingInline = Math.max(0, settings.margin - 20) + 'px';
  };
  body.append(
    choice('배경', 'theme', [['light', '밝게'], ['sepia', '미색'], ['dark', '어둡게']]),
    fonts, el('div', { className: 'field' }, el('span', { textContent: '글자 모양' }), el('div', { className: 'choices' }, toggle('굵게', 'bold'), toggle('기울임', 'italic'))),
    choice('넘기는 효과', 'flip', [['book', '책장 넘김'], ['slide', '밀기'], ['none', '없음']]),
    range('글자 크기', 'size', 14, 34, 1), range('줄 간격', 'leading', 1.3, 2.6, 0.1), range('좌우 여백', 'margin', 8, 56, 4), sample);
  body.onchange = body.onclick = show;
  show();
});

// ---------- 백업 창
$('backup-state').onclick = $('open-backup').onclick = () => sheet('백업', fillBackup);
function fillBackup(body) {
  body.replaceChildren();
  body.append(el('h3', { textContent: '자동 백업' }));
  if (link) {
    const now = el('button', { className: 'main', textContent: '지금 백업' });
    now.onclick = async () => {
      now.disabled = true;
      now.textContent = '백업하는 중';
      try { await runSync({ full: true }); toast('백업했어요.'); } catch (e) { failed(e); }
      if (body.contains(now)) fillBackup(body);
    };
    body.append(
      el('p', { textContent: `${link.repo}에 자동으로 백업합니다. 같은 저장소에 연결한 기기끼리는 앱을 열 때 읽던 자리가 이어집니다.` }),
      el('p', { className: 'soft', textContent: '마지막 백업: ' + (sync.last ? new Date(sync.last).toLocaleString('ko-KR', { dateStyle: 'long', timeStyle: 'short' }) : '아직 없음') }));
    if (sync.error) body.append(el('p', { className: 'danger', textContent: sync.error }));
    const keep = el('input', { type: 'checkbox', checked: !!link.books });
    keep.onchange = async () => {
      link.books = keep.checked;
      await db.setKv('link', link).catch(failed);
      held.clear();
      saveCloud();
      if (!keep.checked) return toast('이제 새 소설은 올리지 않아요. 이미 보관한 소설은 남아 있습니다.');
      sync.dirty = true;
      saveSync();
      toast('소설을 보관하는 중이에요. 끝날 때까지 앱을 열어 두세요.');
      try { await runSync({ full: true }); toast('소설을 모두 보관했어요.'); } catch (e) { failed(e); }
      if (body.contains(keep)) fillBackup(body);
    };
    body.append(
      el('label', { className: 'check' }, keep, el('span', { textContent: '소설 파일도 GitHub에 보관' })),
      el('p', { className: 'soft', textContent: '켜면 책장의 소설 원본을 같은 비공개 저장소에 올립니다. 앱을 다시 설치해도 책장에서 바로 받을 수 있습니다.' }));
    body.append(now, el('button', {
      className: 'quiet', textContent: '연결 해제', onclick: async () => {
        if (!await ask({ title: '자동 백업을 끌까요?', body: '이 기기에서 토큰을 지웁니다. GitHub에 있는 백업은 그대로 남습니다.', ok: '끄기', danger: true })) return;
        link.off = true;
        link = null;
        cloud.clear();
        drop.clear();
        held.clear();
        saveCloud();
        sync = { dirty: true, last: 0, error: '' };
        clearTimeout(syncTimer);
        syncAt = Infinity;
        await db.setKv('link', null).catch(failed);
        saveSync();
        fillBackup(body);
      },
    }));
  } else {
    const repo = el('input', { type: 'text', placeholder: '아이디/저장소이름', autocapitalize: 'off', autocomplete: 'off', spellcheck: false });
    const token = el('input', { type: 'password', placeholder: 'github_pat_…', autocomplete: 'off' });
    const go = el('button', { className: 'main', textContent: '연결하고 백업' });
    const why = el('p', { className: 'danger' });
    why.setAttribute('role', 'alert');
    go.onclick = async () => {
      const next = { repo: repo.value.trim().replace(/^https:\/\/github\.com\//, '').replace(/(\.git)?\/?$/, ''), token: token.value.trim() };
      why.textContent = !/^[\w.-]+\/[\w.-]+$/.test(next.repo) ? '저장소를 "아이디/저장소이름" 모양으로 적어 주세요.' : !next.token ? '토큰을 붙여 넣어 주세요.' : '';
      if (why.textContent) return;
      go.disabled = true;
      go.textContent = '연결하는 중';
      try {
        await runSync({ fresh: true, full: true }, next);
        await db.setKv('link', next);
        link = next;
        toast('연결했어요. 이제 자동으로 백업합니다.');
        if (body.contains(go)) fillBackup(body);
      } catch (e) {
        sync.error = '';
        saveSync();
        why.textContent = e.offline ? 'GitHub에 연결하지 못했어요. 인터넷 연결을 확인해 주세요.' : e.message;
        go.disabled = false;
        go.textContent = '연결하고 백업';
      }
    };
    body.append(
      el('p', { textContent: '읽던 위치, 책갈피, 메모를 GitHub 비공개 저장소에 자동으로 백업합니다. 소설 원본은 연결한 뒤 따로 켜야만 보냅니다.' }),
      el('ol', {},
        el('li', { textContent: 'GitHub에서 비공개(Private) 저장소를 하나 만듭니다.' }),
        el('li', { textContent: 'Settings → Developer settings → Fine-grained tokens에서 토큰을 만듭니다. 방금 만든 저장소만 고르고, Contents 권한을 Read and write로 정합니다.' }),
        el('li', { textContent: '저장소 이름과 토큰을 아래에 붙여 넣습니다. 토큰은 이 기기에만 저장됩니다.' })),
      el('label', { className: 'field' }, el('span', { textContent: '저장소' }), repo),
      el('label', { className: 'field' }, el('span', { textContent: '토큰' }), token), why, go);
  }
  body.append(
    el('h3', { textContent: '파일로 백업' }),
    el('p', { className: 'soft', textContent: '읽던 위치, 책갈피, 메모를 파일로 만들어 구글 드라이브나 파일 앱에 저장합니다. 소설 원본은 들어가지 않습니다.' }),
    el('button', { className: 'row', textContent: '백업 파일 만들기', onclick: exportFile }),
    el('button', { className: 'row', textContent: '백업 파일로 복원', onclick: () => $('restore-file').click() }));
}

async function exportFile() {
  const day = new Date().toLocaleDateString('sv');
  const data = makeBackup([...books.values()], settings);
  const files = [['json', 'application/json'], ['txt', 'text/plain']].map(([ext, type]) => new File([data], `책장-백업-${day}.${ext}`, { type }));
  const file = files.find(f => navigator.canShare?.({ files: [f] }));
  try {
    if (file) return await navigator.share({ files: [file] });
    const url = URL.createObjectURL(files[0]);
    el('a', { href: url, download: files[0].name }).click();
    setTimeout(() => URL.revokeObjectURL(url), 60000);
  } catch (e) { if (e.name !== 'AbortError') failed(new Error('백업 파일을 만들지 못했어요.')); }
}
$('restore-file').onchange = async e => {
  const f = e.target.files[0];
  e.target.value = '';
  if (!f) return;
  try {
    const data = parseBackup(await f.text());
    applyMerge(data, { fresh: true, revive: true });
    changed(SOON);
    const waiting = data.books.filter(b => !books.get(b.id).hasFile && (b.pos || b.marks.some(m => !m.del))).length;
    toast('복원했어요.' + (waiting ? ` 책 ${waiting}권의 기록은 그 책을 추가하면 이어집니다.` : ''));
  } catch (err) { failed(err); }
};

// ---------- 시작
(async () => {
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
  try {
    for (const b of await db.allBooks()) books.set(b.id, b);
    settings = cleanSettings({ ...settings, ...await db.getKv('settings') });
    link = await db.getKv('link') || null;
    sync = { ...sync, ...await db.getKv('sync') };
    const kept = await db.getKv('cloud');
    cloud = new Set(kept?.ids);
    drop = new Set(kept?.drop);
    held = new Set(kept?.held);
    applyLook();
    const last = books.get(await db.getKv('last'));
    if (last?.hasFile) await openBook(last); else showLibrary();
    pull();
  } catch (e) {
    applyLook();
    showLibrary();
    failed(new Error('저장된 책을 불러오지 못했어요. 앱을 완전히 닫았다가 다시 열어 주세요.'));
  }
})();
