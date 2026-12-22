// 한 구간만 다단으로 그려서 쪽을 나눈다. 위치는 항상 본문의 글자 번호.
import { buildSections, sectionAt, lastAtOrBefore, pageShape } from './core.js';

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
    this.view.classList.toggle('spread', cols > 1);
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
    const old = effect && this.copy(), oldFlap = spread && this.copy();
    if (inside) this.show(page);
    else {
      this.render(next);
      this.show(dir > 0 ? 0 : this.pages - 1);
    }
    if (!effect) return true;
    // 기울어진 동안에는 글자 위치를 잴 수 없으므로 미리 재어 둔다
    void [this.start, this.end];
    if (spread) this.flipSpread(dir, old, oldFlap, this.copy());
    else if (book) this.flipLeaf(dir, old);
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

  tilt(deg) { return `perspective(${Math.max(1600, this.step * 2.2)}px) rotateY(${deg}deg)`; }
  shade(el, frames, how) { return el.lastElementChild.animate(frames.map(([offset, opacity]) => ({ offset, opacity })), how); }

  /** 한 쪽 화면: 왼쪽 가장자리를 축으로 책장 한 장이 넘어간다 */
  flipLeaf(dir, old) {
    const [flap, under] = dir > 0 ? [old, this.leaf] : [this.leaf, old];
    flap.style.zIndex = 1;
    flap.style.transformOrigin = '0 50%';
    const how = { duration: 480, easing: 'cubic-bezier(.4, .1, .4, 1)', fill: 'both', direction: dir > 0 ? 'normal' : 'reverse' };
    this.motion = [
      flap.animate([{ transform: this.tilt(0) }, { transform: this.tilt(-90) }], how),
      this.shade(flap, [[0, 0], [1, .3]], how),
      this.shade(under, [[0, .25], [1, 0]], how),
    ];
  }

  /** 두 쪽 화면: 가운데를 축으로 앞면(이전 쪽)이 넘어가고 뒷면(새 쪽)이 내려앉는다 */
  flipSpread(dir, old, front, back) {
    const left = 'inset(0 50% 0 0)', right = 'inset(0 0 0 50%)';
    old.style.clipPath = back.style.clipPath = dir > 0 ? left : right;
    front.style.clipPath = dir > 0 ? right : left;
    old.style.zIndex = 1;
    front.style.zIndex = back.style.zIndex = 2;
    const how = { duration: 640, fill: 'both' };
    const up = 'cubic-bezier(.5, 0, .9, .6)', down = 'cubic-bezier(.1, .4, .5, 1)';
    this.motion = [
      front.animate([{ transform: this.tilt(0), easing: up }, { offset: .5, transform: this.tilt(-90 * dir) }, { transform: this.tilt(-90 * dir) }], how),
      back.animate([{ transform: this.tilt(90 * dir) }, { offset: .5, transform: this.tilt(90 * dir), easing: down }, { transform: this.tilt(0) }], how),
      this.shade(front, [[0, 0], [.5, .3], [1, .3]], how),
      this.shade(back, [[0, .3], [.5, .3], [1, 0]], how),
      this.shade(this.leaf, [[0, .25], [.5, 0], [1, 0]], how),
      this.shade(old, [[0, 0], [.5, 0], [1, .25]], how),
    ];
  }

  /** 넘어가는 중이면 바로 끝낸다 */
  settle() {
    for (const m of this.motion) { m.onfinish = null; m.cancel(); }
    this.motion = [];
    this.leaf.style.zIndex = this.leaf.style.transformOrigin = '';
    for (const c of this.copies) {
      c.used = false;
      Object.assign(c.el.style, { visibility: 'hidden', clipPath: '', zIndex: '', transformOrigin: '' });
    }
  }
  get start() { return this.startOf(this.page); }
  get end() { return this.startOf(this.page + 1); }
  get atEnd() { return this.section === this.sections.length - 1 && this.page === this.pages - 1; }
}
