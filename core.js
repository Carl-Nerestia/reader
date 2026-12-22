// 화면과 무관한 본문 계산

export const ENCODINGS = { 'utf-8': 'UTF-8', 'euc-kr': '옛 한글 (EUC-KR/CP949)', 'utf-16le': 'UTF-16 LE', 'utf-16be': 'UTF-16 BE' };

const badCount = (bytes, enc) => (new TextDecoder(enc).decode(bytes).match(/\uFFFD/g) || []).length;

export function detectEncoding(bytes) {
  const [a, b, c] = bytes;
  if (a === 0xFF && b === 0xFE) return 'utf-16le';
  if (a === 0xFE && b === 0xFF) return 'utf-16be';
  if (a === 0xEF && b === 0xBB && c === 0xBF) return 'utf-8';
  // BOM 없는 UTF-16은 공백과 줄바꿈 때문에 0 바이트가 섞여 있다
  const n = Math.min(bytes.length, 8192);
  let even = 0, odd = 0;
  for (let i = 0; i < n; i++) if (bytes[i] === 0) i % 2 ? odd++ : even++;
  if (even + odd > n * 0.01) return odd >= even ? 'utf-16le' : 'utf-16be';
  try { new TextDecoder('utf-8', { fatal: true }).decode(bytes); return 'utf-8'; } catch { /* 아래에서 비교 */ }
  const sample = bytes.subarray(0, 200000);
  return badCount(sample, 'utf-8') <= badCount(sample, 'euc-kr') ? 'utf-8' : 'euc-kr';
}

export const decode = (bytes, enc) =>
  new TextDecoder(enc).decode(bytes).replace(/\r\n?/g, '\n').replace(/\0/g, '');

const OPEN = '[\\s\\[<〈【《「(#*=◆■●-]*';
const END = '(?=$|[\\s.:,~\\])>〉】》」–—-])';
const UNIT = '(?:화|장|부|권|편|회|막|절|챕터)';
const WITH_JE = new RegExp(`^${OPEN}제\\s*(?:\\d{1,5}|[일이삼사오육칠팔구십백천]+)\\s*${UNIT}${END}`);
const NUMBER = new RegExp(`^${OPEN}\\d{1,5}\\s*${UNIT}${END}`);
const NAMED = new RegExp(`^${OPEN}(?:프롤로그|에필로그|외전|서장|종장|prologue|epilogue)${END}`, 'i');
const ENGLISH = new RegExp(`^${OPEN}(?:chapter|episode|ep\\.?|part)\\s*(?:\\d{1,5}|[ivxlc]+)${END}`, 'i');
const TITLED = /^\S.{0,30}?\s제?\d{1,5}화$/;
const SENTENCE = /(?:[다요죠까]|[가-힣])[.?!]["'”’]?$/;

function* linesOf(text) {
  for (let at = 0; at <= text.length;) {
    let end = text.indexOf('\n', at);
    if (end < 0) end = text.length;
    yield [at, end];
    at = end + 1;
  }
}

export function findToc(text) {
  const toc = [], plain = [];
  for (const [at, end] of linesOf(text)) {
    if (end - at < 1 || end - at > 80) continue;
    const s = text.slice(at, end).trim();
    if (!s || s.length > 50) continue;
    if (WITH_JE.test(s) || ENGLISH.test(s) || TITLED.test(s) ||
        ((NUMBER.test(s) || NAMED.test(s)) && !SENTENCE.test(s))) toc.push({ pos: at, title: s });
    else if (/^\d{1,3}\s*[.)]?$/.test(s) || /^\d{1,3}\.\s+\S.{0,30}$/.test(s)) plain.push({ pos: at, title: s });
  }
  return toc.length || plain.length < 3 ? toc : plain;
}

export function buildSections(text, toc, max = 30000) {
  const starts = [...new Set([0, ...toc.map(t => t.pos), text.length])];
  const out = [];
  for (let i = 0; i + 1 < starts.length; i++) {
    let at = starts[i];
    const stop = starts[i + 1];
    while (stop - at > max) {
      let cut = text.lastIndexOf('\n', at + max - 1) + 1;
      if (cut <= at + max / 2) {
        cut = at + max;
        if ((text.charCodeAt(cut) & 0xFC00) === 0xDC00) cut--;
      }
      out.push({ start: at, end: cut });
      at = cut;
    }
    if (stop > at) out.push({ start: at, end: stop });
  }
  return out.length ? out : [{ start: 0, end: text.length }];
}

/** 조건을 만족하는 마지막 항목. 목록은 위치순 */
export function lastAtOrBefore(list, pos, key) {
  let lo = 0, hi = list.length - 1, found = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (list[mid][key] <= pos) { found = mid; lo = mid + 1; } else hi = mid - 1;
  }
  return found;
}
export const sectionAt = (sections, pos) => Math.max(0, lastAtOrBefore(sections, pos, 'start'));

/** 화면 크기에 맞는 단 수와 한 단의 좌우 여백(px). 넓은 가로 화면은 책처럼 두 단, 한 줄은 너무 길지 않게 */
export function pageShape(width, height, size, margin) {
  const tablet = Math.min(width, height) >= 600;
  const cols = tablet && width > height && width >= 960 ? 2 : 1;
  const spare = (width / cols - 48 - size * 38) / 2;
  return { cols, side: Math.round(margin + Math.max(tablet ? 16 : 0, spare)) };
}

export function search(text, query, limit = 300) {
  const re = new RegExp(query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi');
  const hits = [];
  for (let m; (m = re.exec(text));) {
    if (hits.length === limit) return { hits, more: true };
    hits.push(m.index);
  }
  return { hits, more: false };
}

export const excerpt = (text, pos, n = 60) =>
  text.slice(pos, pos + 400).trim().split('\n')[0].slice(0, n);
