// 한 구간만 다단으로 그려서 쪽을 나눈다. 위치는 항상 본문의 글자 번호.
import { buildSections, sectionAt, lastAtOrBefore, pageShape } from './core.js';

const easePeel = p => { const q = p ** .8; return q * q * (3 - 2 * q); };

/**
 * 종이를 e(0~1)만큼 넘겼을 때의 모양. 접힌 선의 아래쪽이 먼저 나아가고 끝에서는 곧게 선다.
 * 오른쪽 끝을 드는 경우로 계산하고, 이전 쪽(dir < 0)은 좌우를 뒤집는다.
 * front: 아직 누워 있는 앞면, flap과 sheet: 접혀 올라온 뒷면의 모양과 자리, fold: 접힌 선
 */
export function foldAt(e, w, h, spread, dir) {
  const hinge = spread ? w / 2 : 0, shift = spread ? 0 : w;
  const lean = .36 * (1 - e), low = w - (w - hinge) * e, high = low + h * lean;
  const a = Math.atan(lean), cos = Math.cos(2 * a), sin = Math.sin(2 * a);
  // 접힌 선에 비춘 뒷면은 2a만큼 돌아간 종이와 같다
  const off = low - 2 * hinge - shift;
  let tx = low + cos * off + sin * h, ty = h + sin * off - cos * h;
  if (dir < 0) { tx = w - cos * w - tx; ty += sin * w; }
  const x = v => (dir < 0 ? w - v : v).toFixed(2) + 'px';
  const poly = (l1, r1, r2, l2) => `polygon(${x(l1)} 0px, ${x(r1)} 0px, ${x(r2)} ${h}px, ${x(l2)} ${h}px)`;
  const n = v => +v.toFixed(5) || 0, lifted = (w - hinge) * e;
  return {
    front: poly(-w, high, low, -w),
    flap: poly(0, 2 * hinge - high + shift, 2 * hinge - low + shift, 0),
    sheet: `matrix(${n(cos)}, ${n(dir * sin)}, ${n(-dir * sin)}, ${n(cos)}, ${n(tx)}, ${n(ty)})`,
    fold: `translate(${x(low)}, ${h}px) rotate(${n(dir * a)}rad) skewY(${n(dir * a)}rad) scaleX(${n(dir * Math.max(.01, Math.min(1, lifted / 110)))})`,
    edge: n(Math.min(1, lifted / 120)),
    crease: n(Math.min(1, (1 - e) * 5)),
  };
}

export class Pager {
  constructor(view, body) {
    this.view = view;
    this.body = body;
    this.leaf = body.parentElement;
    this.motion = [];
    this.copies = [];
    this.version = 0;
    this.text = '';
  }

  load(text, toc) {
    this.text = text;
    this.tocStarts = new Set(toc.map(t => t.pos));
    this.sections = buildSections(text, toc);
    this.section = -1;
  }

  /** 단 사이 간격을 여백의 두 배로 두어 한 쪽(한 단 또는 두 단)이 화면 폭과 같다 */
  layout(size, margin) {
    this.settle();
    this.step = this.view.clientWidth;
    const { cols, side } = pageShape(this.step, this.view.clientHeight, size, margin);
    this.cols = cols;
    const s = this.body.style, width = this.step - side * 2 + 'px';
    s.width = width;
    s.columnCount = cols > 1 ? cols : 'auto';
    s.columnWidth = cols > 1 ? 'auto' : width;
    s.columnGap = side * 2 + 'px';
    s.left = side + 'px';
    this.section = -1;
  }

  render(index) {
    if (index === this.section) return;
    this.section = index;
    this.version++;
    const { start, end } = this.sections[index];
    this.paras = [];
    const frag = document.createDocumentFragment();
    let blanks = 0;
    for (let at = start; at < end;) {
      let stop = this.text.indexOf('\n', at);
      if (stop < 0 || stop > end) stop = end;
      const line = this.text.slice(at, stop);
      const empty = !line.trim();
      blanks = empty ? blanks + 1 : 0;
      if (blanks < 3) {
        const p = document.createElement('p');
        if (empty) p.className = 'blank';
        else {
          p.textContent = line;
          if (this.tocStarts.has(at)) p.className = 'chapter';
        }
        frag.append(p);
        this.paras.push({ start: at, el: p, len: empty ? 0 : line.length });
      }
      at = stop + 1;
    }
    while (this.paras.length > 1 && !this.paras.at(-1).len) {
      this.paras.pop();
      frag.lastChild.remove();
    }
    this.body.replaceChildren(frag);
    this.starts = [start];
    this.pages = this.columnOf(end - 1) + 1;
  }

  columnOf(pos) {
    const p = this.paras[Math.max(0, lastAtOrBefore(this.paras, pos, 'start'))];
    if (!p) return 0;
    let rect;
    if (p.len) {
      const node = p.el.firstChild, range = document.createRange();
      const from = Math.min(pos - p.start, p.len - 1);
      for (let i = from; i < Math.min(from + 4, p.len) && !rect; i++) {
        range.setStart(node, i);
        range.setEnd(node, i + 1);
        rect = [...range.getClientRects()].find(r => r.width > 0);
      }
    }
    if (!rect) {
      const all = p.el.getClientRects();
      rect = p.len && pos > p.start ? all[all.length - 1] : all[0];
    }
    if (!rect) return 0;
    return Math.max(0, Math.floor((rect.left - this.body.getBoundingClientRect().left + 1) / this.step));
  }

  /** 이 구간에서 n번째 쪽의 첫 글자 번호 */
  startOf(n) {
    const { start, end } = this.sections[this.section];
    if (n <= 0) return start;
    if (n >= this.pages) return end;
    if (this.starts[n] === undefined) {
      let lo = start, hi = end;
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (this.columnOf(mid) >= n) hi = mid; else lo = mid + 1;
      }
      this.starts[n] = lo;
    }
    return this.starts[n];
  }

  show(page) {
    this.page = Math.max(0, Math.min(page, this.pages - 1));
    this.body.style.transform = `translateX(${-this.page * this.step}px)`;
  }

  goto(pos) {
    this.settle();
    this.render(sectionAt(this.sections, pos));
    this.show(this.columnOf(pos));
  }

  /** 넘어갔으면 true. effect: 'x' | 'y' 그 방향으로 밀기, 'book' 책장 넘김, 없으면 바로 바꾼다 */
  turn(dir, effect) {
    const page = this.page + dir, inside = page >= 0 && page < this.pages;
    const next = this.section + dir;
    if (!inside && (next < 0 || next >= this.sections.length)) return false;
    this.settle();
    const book = effect === 'book', spread = book && this.cols > 1;
    const old = effect && this.copy();
    if (inside) this.show(page);
    else {
      this.render(next);
      this.show(dir > 0 ? 0 : this.pages - 1);
    }
    if (!effect) return true;
    if (book) this.peel(dir, old, spread && this.copy());
    else this.slide(dir, effect, old);
    this.motion[0].onfinish = () => this.settle();
    return true;
  }

  /** 지금 쪽과 똑같은 겹. 구간이나 모양이 그대로면 전에 만든 것을 다시 쓴다 */
  copy() {
    let c = this.copies.find(x => !x.used && x.version === this.version);
    if (!c) {
      const i = this.copies.findIndex(x => !x.used && x.version !== this.version);
      if (i >= 0) this.copies.splice(i, 1)[0].el.remove();
      c = { version: this.version, el: this.leaf.cloneNode(true) };
      c.el.firstElementChild.removeAttribute('id');
      c.el.ariaHidden = 'true';
      this.view.prepend(c.el);
      this.copies.push(c);
    }
    c.used = true;
    c.el.firstElementChild.style.transform = this.body.style.transform;
    c.el.style.visibility = 'visible';
    return c.el;
  }

  slide(dir, axis, old) {
    const x = axis === 'x' ? dir * this.step : 0, y = axis === 'y' ? dir * this.view.clientHeight : 0;
    const how = { duration: axis === 'x' ? 280 : 320, easing: 'cubic-bezier(.25, .7, .25, 1)', fill: 'both' };
    this.motion = [
      this.leaf.animate([{ transform: `translate(${x}px, ${y}px)` }, { transform: 'none' }], how),
      old.animate([{ transform: 'none' }, { transform: `translate(${-x}px, ${-y}px)` }], how),
    ];
  }

  /** 종이가 모서리부터 말리며 넘어간다. 다음 쪽은 오른쪽 끝부터, 이전 쪽은 왼쪽 끝부터 들린다 */
  peel(dir, old, back) {
    if (!this.extras) {
      this.extras = ['leaf sheet', 'edge', 'fold'].map(className => {
        const e = Object.assign(document.createElement('div'), { className, ariaHidden: 'true' });
        this.view.append(e);
        return e;
      });
    }
    const [sheet, edge, fold] = this.extras, flap = back || sheet;
    const w = this.step, h = this.view.clientHeight, spread = !!back;
    const frames = Array.from({ length: 31 }, (_, i) => foldAt(easePeel(i / 30), w, h, spread, dir));
    old.style.zIndex = 1; edge.style.zIndex = 2; flap.style.zIndex = 3; fold.style.zIndex = 4;
    edge.classList.toggle('back', dir < 0);
    flap.style.transformOrigin = '0 0';
    for (const e of [flap, edge, fold]) e.style.visibility = 'visible';
    const how = { duration: spread ? 680 : 560, fill: 'both' };
    this.motion = [
      old.animate(frames.map(f => ({ clipPath: f.front })), how),
      flap.animate(frames.map(f => ({ clipPath: f.flap, transform: f.sheet })), how),
      edge.animate(frames.map(f => ({ transform: f.sheet, opacity: f.edge })), how),
      fold.animate(frames.map(f => ({ transform: f.fold, opacity: f.crease })), how),
    ];
  }

  /** 넘어가는 중이면 바로 끝낸다 */
  settle() {
    for (const m of this.motion) { m.onfinish = null; m.cancel(); }
    this.motion = [];
    for (const c of this.copies) c.used = false;
    for (const e of [...this.copies.map(c => c.el), ...this.extras || []]) {
      Object.assign(e.style, { visibility: 'hidden', zIndex: '', transformOrigin: '' });
    }
  }
  get start() { return this.startOf(this.page); }
  get end() { return this.startOf(this.page + 1); }
  get atEnd() { return this.section === this.sections.length - 1 && this.page === this.pages - 1; }
}
