/** 地図の上を四角く囲む枠（範囲を選ぶ・範囲に拡大する・書き出す範囲を決める道具で使う）。2D のときだけ働く */
import { h } from '../ui/dom.js';

export class RubberBand {
  #from = null;
  #to = null;
  #node = null;

  constructor(view) { this.view = view; }

  /** 囲み始める → 始められたか */
  start(at) {
    if (this.view.is3d || !this.view.project.epsg) return false;
    this.#from = this.#to = at;
    return true;
  }

  move(at) {
    if (!this.#from) return;             // 囲んでいる途中で、取り消したあと
    this.#to = at;
    if (!this.#node) this.view.host.append(this.#node = h('div.rubber-band'));
    const { px: x0, py: y0 } = this.#from, { px: x1, py: y1 } = at;
    Object.assign(this.#node.style, { left: `${Math.min(x0, x1)}px`, top: `${Math.min(y0, y1)}px`, width: `${Math.abs(x1 - x0)}px`, height: `${Math.abs(y1 - y0)}px` });
  }

  /** 囲むのをやめる → 囲んでいる途中だったか */
  cancel() {
    const drawing = !!this.#from;
    this.end();
    return drawing;
  }

  /** 囲み終える → 囲んだ範囲 [西, 南, 東, 北]。least（px）より小さいとき、least がないとき（取り消し）は null */
  end(least) {
    const from = this.#from, to = this.#to;
    this.#node?.remove();
    this.#from = this.#to = this.#node = null;
    if (!from || !least) return null;
    const { px: x0, py: y0 } = from, { px: x1, py: y1 } = to;
    if (Math.max(Math.abs(x1 - x0), Math.abs(y1 - y0)) < least) return null;
    const a = this.view.pick(x0, y0), b = this.view.pick(x1, y1);
    return [Math.min(a.e, b.e), Math.min(a.n, b.n), Math.max(a.e, b.e), Math.max(a.n, b.n)];
  }
}
