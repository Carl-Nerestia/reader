// 한 구간만 다단으로 그려서 쪽을 나눈다. 위치는 항상 본문의 글자 번호.
import { buildSections, sectionAt, lastAtOrBefore } from './core.js';

export class Pager {
  constructor(view, body) {
    this.view = view;
    this.body = body;
    this.text = '';
  }

  load(text, toc) {
    this.text = text;
    this.tocStarts = new Set(toc.map(t => t.pos));
    this.sections = buildSections(text, toc);
    this.section = -1;
  }

  /** margin: 좌우 여백(px). 단 사이 간격을 여백의 두 배로 두어 한 쪽이 화면 폭과 같다 */
  layout(margin) {
    this.step = this.view.clientWidth;
    this.body.style.width = this.step - margin * 2 + 'px';
    this.body.style.columnWidth = this.step - margin * 2 + 'px';
    this.body.style.columnGap = margin * 2 + 'px';
    this.body.style.left = margin + 'px';
    this.section = -1;
  }

  render(index) {
    if (index === this.section) return;
    this.section = index;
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
    this.render(sectionAt(this.sections, pos));
    this.show(this.columnOf(pos));
  }

  /** 넘어갔으면 true */
  turn(dir) {
    const page = this.page + dir;
    if (page >= 0 && page < this.pages) { this.show(page); return true; }
    const next = this.section + dir;
    if (next < 0 || next >= this.sections.length) return false;
    this.render(next);
    this.show(dir > 0 ? 0 : this.pages - 1);
    return true;
  }

  get start() { return this.startOf(this.page); }
  get end() { return this.startOf(this.page + 1); }
  get atEnd() { return this.section === this.sections.length - 1 && this.page === this.pages - 1; }
}
