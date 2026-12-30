/** 地図の表示範囲の履歴：「直前の表示領域」「次の表示領域」で行き来する。'change'：戻れるか・進めるかが変わった */
import { Emitter } from '../core/emitter.js';

const SETTLE_MS = 300;                 // 視点がこれだけ止まったら、1つの表示として覚える
const LIMIT = 50;

/** ほとんど同じ視点か */
const near = (a, b) => a.mode === b.mode && Math.abs(a.metersPerPixel / b.metersPerPixel - 1) < 0.01 && Math.abs(a.pitch - b.pitch) < 0.01 && Math.abs(a.azimuth - b.azimuth) < 0.01
  && Math.hypot(a.target.e - b.target.e, a.target.n - b.target.n) < a.metersPerPixel * 3;

export class ViewHistory extends Emitter {
  #list = [];
  #at = -1;                            // いまの表示の番号
  #timer = 0;

  constructor(project, view) {
    super();
    this.view = view;
    view.on('view', () => {
      clearTimeout(this.#timer);
      this.#timer = setTimeout(() => { if (project.layers.length) this.#remember(); }, SETTLE_MS);
    });
    project.on('crs', () => { this.#list = []; this.#at = -1; this.emit('change'); });
  }

  get canBack() { return this.#at > 0; }
  get canForward() { return this.#at < this.#list.length - 1; }

  #remember() {
    if (this.view.moving) return;
    const state = this.view.getState();
    if (this.#at >= 0 && near(this.#list[this.#at], state)) return;
    this.#list = [...this.#list.slice(0, this.#at + 1), state].slice(-LIMIT);
    this.#at = this.#list.length - 1;
    this.emit('change');
  }

  /** step：-1 で直前、1 で次の表示にする */
  go(step) {
    this.#remember();                  // 動かしてすぐに押されたときも、いまの表示を覚えてから移る
    const state = this.#list[this.#at + step];
    if (!state) return;
    this.#at += step;
    this.view.setState({ ...state, exaggeration: this.view.exaggeration });
    this.emit('change');
  }
}
