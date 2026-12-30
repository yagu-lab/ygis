/**
 * 地図に点・線・面を描く道具。新しい地物・計測・断面図の線に使う。
 *  クリックで点を加え、ダブルクリック・右クリック・Enter で終える。Backspace で1つ戻し、Esc で描きかけを消す。
 *  くり抜きや分割のように、もとからある地物に働くものでは、描いている間、相手の地物の辺を赤く示す。
 */
import { measureShape, QUICK_EFFORT } from '../analysis/measure.js';
import { crossesItself } from '../core/geometry.js';
import { snapAt } from '../map/find-features.js';
import { markTarget, SKETCH_STYLE, SNAP_STYLE, VERTEX_STYLE } from '../map/mark-styles.js';
import { summaryRows } from '../ui/measure-rows.js';
import { notify } from '../ui/messages.js';
import { repeatGuard } from './tools.js';

const LEAST = { point: 1, line: 2, polygon: 3 };      // 終えるのに必要な点の数
const SETTLE_MS = 180;                                // カーソルがこれだけ止まったら、面積を正確に計算し直す

export class SketchTool {
  cursor = 'crosshair';
  points = [];
  #hover = null;                                      // カーソルの下の点
  #isRepeat = repeatGuard();
  #aimed = [];                                        // 赤く示している、相手の地物
  #timer = 0;
  #result = null;

  /**
   * context = { project, view, editor, results（計測の設定）, tools }
   * options = { geometry, title, guide（描く前に出す案内。なくてもよい）, onFinish(図形)（false を返したら、直せるように、描いた点を残す）,
   *   measures（長さや面積を出すか）, keep（終えたあとも、描いたものと結果を残すか）, extras(道具)（小窓に加えるボタン）,
   *   targets(点の並び)（その点の並びを描いたときに、相手になる地物の一覧）, choices（選べる種類 [[図形の種類, 文字]]） }
   */
  constructor(context, options) {
    Object.assign(this, context, { measures: true }, options);
    this.project.on('ground', () => { if (this.tools.isUsing(this)) this.#draw(); });
    if (this.targets) this.project.on('data', () => { if (this.tools.isUsing(this)) this.#aim([]); });      // 形が変わったので、次に描くときに探し直す
  }

  get hint() { return this.geometry === 'point' ? 'クリック：点を追加　Esc：終わる　' : 'クリック：点を追加　ダブルクリック・右クリック：描き終える　Esc：キャンセル　'; }

  start() { this.clear(); }
  stop() { this.clear(); }

  clear() {
    this.points = [];
    this.done = null;
    this.#hover = null;
    this.#draw();
  }

  /** 描く図形の種類を変える */
  setGeometry(geometry) {
    this.geometry = geometry;
    this.clear();
  }

  /** 画面の点 → 地図の座標の点。スナップが入っていれば、近くの頂点や線にぴったり合わせる */
  #locate(at) {
    const point = at && this.view.pickGround(at.px, at.py);
    if (!point) return null;
    const snap = this.editor.snapping ? snapAt(this.view, this.project.layers, point) : null;
    return { point: snap?.point ?? [point.e, point.n], snap };
  }

  move(at) {
    if (this.done) return;
    this.#hover = this.#locate(at);
    this.#draw();
  }

  click(at) {
    if (this.#isRepeat(at)) return;
    if (this.done) this.clear();
    const found = this.#locate(at);
    if (!found || String(found.point) === String(this.points.at(-1))) return;
    this.points = [...this.points, found.point];
    this.#hover = found;
    if (this.geometry === 'point') this.finish(); else this.#draw();
  }

  double() { if (!this.done) this.finish(); }

  menu() { if (this.points.length) this.finish(); }

  key(ev) {
    if (ev.key === 'Enter') this.finish();
    else if (ev.key === 'Backspace' || ev.key === 'Delete') this.stepBack();
    else if ((ev.ctrlKey || ev.metaKey) && !ev.shiftKey && ev.key.toLowerCase() === 'z' && this.points.length && !this.done) this.stepBack();
    else return false;
    return true;
  }

  escape() {
    if (!this.points.length) return false;
    this.clear();
    return true;
  }

  stepBack() {
    if (this.done) return;
    this.points = this.points.slice(0, -1);
    this.#isRepeat(null);                             // 戻した直後に同じ所をクリックしたら、新しい点と数える
    this.#draw();
  }

  /** 点の並び → 図形（shapefile.js の持ち方） */
  #shape(points) {
    if (this.geometry === 'point') return points;
    return this.geometry === 'line' ? [points] : [[[...points, points[0]]]];
  }

  finish() {
    if (this.done || this.points.length < LEAST[this.geometry]) return;
    const shape = this.#shape(this.points);
    if (this.geometry === 'polygon' && crossesItself(shape[0][0])) {
      notify('warning', '線が交差しています', '「1つ戻す」で、交差しないように直してください。');
      return;
    }
    if (this.keep) {
      this.done = shape;
      this.#draw();
    } else if (this.onFinish(shape) !== false) this.clear();
  }

  // ---- 表示 ----

  /** 相手の地物の辺を、赤く示す */
  #aim(features) {
    if (features.length === this.#aimed.length && features.every((feature, i) => feature === this.#aimed[i])) return;
    this.#aimed = features;
    markTarget(this.view, this.editor.layer, features.map(({ shape }) => shape));
  }

  #draw() {
    const { view, geometry, points } = this, hover = this.done ? null : this.#hover;
    const all = hover && points.length && hover.point !== points.at(-1) ? [...points, hover.point] : points;
    const shaped = geometry === 'polygon' && all.length > 2 ? 'polygon' : 'line';
    view.mark('sketch', geometry !== 'point' && all.length > 1 ? { geometry: shaped, features: [{ shape: shaped === 'polygon' ? this.#shape(all) : [all] }], style: SKETCH_STYLE } : null);
    view.mark('vertices', points.length ? { geometry: 'point', features: [{ shape: points }], style: VERTEX_STYLE } : null);
    view.mark('snap', hover?.snap ? { geometry: 'point', features: [{ shape: [hover.point] }], style: SNAP_STYLE } : null);
    if (this.targets) this.#aim(points.length ? this.targets(all) : []);

    clearTimeout(this.#timer);
    const measure = (effort) => {
      this.#result = this.measures && geometry !== 'point' && all.length >= LEAST[geometry] ? measureShape(geometry, this.#shape(all), this.project.terrain, this.results.settings.span, effort) : null;
      this.tools.refresh();
    };
    if (this.done) measure();
    else {
      measure(QUICK_EFFORT);
      if (geometry === 'polygon' && this.#result) this.#timer = setTimeout(measure, SETTLE_MS);
    }
  }

  card() {
    const drawing = this.points.length > 0 && !this.done, enough = this.points.length >= LEAST[this.geometry];
    const buttons = this.geometry === 'point' ? [] : [
      { label: '描き終える', run: () => this.finish(), primary: true, disabled: !drawing || !enough },
      { label: '1つ戻す', run: () => this.stepBack(), disabled: !drawing },
      { label: this.done ? '消去' : 'キャンセル', run: () => this.clear(), disabled: !this.points.length },
    ];
    return {
      title: this.title, rows: this.#result ? summaryRows(this.#result) : [], note: this.points.length && this.measures ? `使った DEM：${this.project.terrain.name}` : this.guide, buttons: [...buttons, ...(this.extras?.(this) ?? [])],
      modes: this.choices && { items: this.choices, value: this.geometry, pick: (geometry) => this.setGeometry(geometry) },
    };
  }
}
