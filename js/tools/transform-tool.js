/**
 * 地物をまるごと動かす・回す道具。
 *  地物をクリックすると持ち上がり（辺が赤くなる）、カーソルに付いてくる。もう一度クリックした所で決まる。つかんだままドラッグして、離した所で決めてもよい。
 *  「地物を選択」で選んである地物を持ち上げると、選んであるものがまとめて動く。この道具では、何も選ばない（決めたあとは、選択も赤い辺も残らない。app/editor.js の apply）。
 */
import { num } from '../core/format.js';
import { growBox, linesOf, mapPoints } from '../core/geometry.js';
import { featuresAt, snapAt } from '../map/find-features.js';
import { GRIP_STYLE, markTarget, SNAP_STYLE } from '../map/mark-styles.js';
import { meters } from '../ui/measure-rows.js';
import { repeatGuard } from './tools.js';

const GRIP_PX = 12;                  // 角や、回す中心の印をつかめる範囲
const TURN_STEP = 15;                // Shift を押しながら回すときの、角度の刻み（度）

class TransformTool {
  #lifted = [];                      // 持ち上げている地物
  #isRepeat = repeatGuard();
  under = [];                        // カーソルの下の、クリックすると持ち上がる地物
  convert = null;                    // 点を動かす関数（まだ動いていなければ null）
  rows = [];

  /** context = { project, view, selection, editor, tools } */
  constructor(context) { Object.assign(this, context); }

  get lifted() { return this.#lifted; }
  get lifting() { return this.#lifted.length > 0; }
  get cursor() { return this.lifting ? 'grabbing' : this.under.length ? 'move' : 'grab'; }

  start() {
    const watch = ['data', 'crs'].map((type) => this.project.on(type, () => { this.under = []; this.cancel(); }));      // 「元に戻す」などで形が変わったら、持ち上げているものを放す
    this.#stopWatching = () => watch.forEach((stop) => stop());
    this.show();
  }

  stop() {
    this.#stopWatching();
    this.under = [];
    this.release();
    markTarget(this.view, null);
    for (const name of ['snap', 'grip']) this.view.mark(name, null);
  }

  #stopWatching = () => {};

  mark(name, points, style) { this.view.mark(name, points && { geometry: 'point', features: [{ shape: points }], style }); }

  /** 画面の点 → 地図の地点 { e, n, height }（地図の外なら null） */
  locate(at) { return at && this.view.pickGround(at.px, at.py); }

  /** 地点 point から、点 [x, y] までの距離が、つかめる範囲の何倍か */
  farness(point, [x, y]) { return Math.hypot(x - point.e, y - point.n) / (this.view.metersPerPixelAt(point) * GRIP_PX); }

  /** 地点 point を [x, y] に置いたときの、吸い付く相手（スナップを切っていれば null）。features：相手にしない地物 */
  snap(point, [e, n], features) {
    const found = this.editor.snapping ? snapAt(this.view, this.project.layers, { ...point, e, n }, { features }) : null;
    this.mark('snap', found && [found.point], SNAP_STYLE);
    return found?.point ?? [e, n];
  }

  /** 画面の点の下の地物（選んであるものなら、選んであるものすべて） */
  #find(at) {
    const { layer } = this.editor, hits = at ? featuresAt(this.view, [layer], at).map(({ feature }) => feature) : [];
    const chosen = this.selection.layer?.data === layer.data ? [...this.selection.features].filter(({ shape }) => shape) : [];
    return hits.some((feature) => chosen.includes(feature)) ? chosen : hits.slice(0, 1);
  }

  /** 画面の点の下の地物を持ち上げる → 持ち上がったか */
  #lift(at) {
    this.under = this.#lifted = this.#find(at);
    if (!this.lifting) return false;
    this.begin(this.locate(at));
    this.show();
    return true;
  }

  move(at, ev) {
    if (this.lifting) { if (at) this.#follow(at, ev); return; }
    const before = this.under;
    this.under = this.#find(at);
    if (this.under[0] !== before[0] || this.under.length !== before.length) this.show();
  }

  /** 持ち上げたあとのドラッグは、地図の移動にする */
  grab(at) { return !this.lifting && this.#lift(at); }
  drag(at, ev) { if (this.lifting) this.#follow(at, ev); }
  drop(done) { if (done) this.#place(); else this.cancel(); }

  /** 持ち上げる・置く。ダブルクリックの2回目は数えない（持ち上げてすぐ、わずかにずれた所に置いてしまわないように） */
  click(at, ev) {
    if (this.#isRepeat(at)) return;
    if (!this.lifting) { this.#lift(at); return; }
    this.#follow(at, ev);
    this.#place();
  }

  menu() { this.cancel(); }

  #follow(at, ev) {
    const point = this.locate(at);
    if (!point) return;
    this.turn(point, ev);
    this.show();
  }

  /** いまの所に置いて決める */
  #place() {
    const { convert, lifted } = this, { layer } = this.editor;
    this.release();
    if (convert) this.editor.apply(this.label, { shapes: lifted.map((feature) => [feature, mapPoints(layer.geometry, feature.shape, convert)]) });
    this.show();
  }

  release() {
    this.#lifted = [];
    this.convert = null;
    this.rows = [];
    this.view.mark('snap', null);
  }

  /** 持ち上げる前に戻す */
  cancel() {
    this.release();
    this.show();
  }

  escape() {
    if (!this.lifting) return false;
    this.cancel();
    return true;
  }

  /** 持ち上げている間：Ctrl+Z は、持ち上げる前に戻す。地物を消すキーは働かせない */
  key(ev) {
    if (!this.lifting) return false;
    const isUndo = (ev.ctrlKey || ev.metaKey) && ev.key.toLowerCase() === 'z';
    if (isUndo) this.cancel();
    return isUndo || ev.key === 'Delete' || ev.key === 'Backspace';
  }

  show() {
    const { layer } = this.editor, { convert } = this;
    markTarget(this.view, layer, this.lifted.map(({ shape }) => (convert ? mapPoints(layer.geometry, shape, convert) : shape)));
    this.view.canvas.style.cursor = this.cursor;
    this.tools.refresh();
  }

  card() {
    const { lifted: { length } } = this, note = length > 1 ? `選択中の ${length} 件を、まとめて${this.verb}ます。` : '';
    return { title: this.title, rows: this.rows, note, buttons: [{ label: 'キャンセル', run: () => this.cancel(), disabled: !length }] };
  }
}

/** 地物を移動 */
export class MoveTool extends TransformTool {
  title = '地物を移動';
  label = '地物の移動';
  verb = '動かし';
  hint = '地物をクリック：持ち上げる　もう一度クリック：置く　Esc・右クリック：キャンセル　';
  #from = null;                      // 持った地点。角の近くを持ったら、その角
  #offset = null;                    // 持った地点と、カーソルの位置のずれ
  #isCorner = false;

  begin(point) {
    const { geometry } = this.editor.layer;
    let corner = null, limit = 1;
    for (const { shape } of this.lifted) {
      for (const each of geometry === 'point' ? shape : linesOf(geometry, shape).flat()) {
        const far = this.farness(point, each);
        if (far <= limit) { limit = far; corner = each; }
      }
    }
    this.#isCorner = !!corner;
    this.#from = corner ?? [point.e, point.n];
    this.#offset = [this.#from[0] - point.e, this.#from[1] - point.n];
  }

  turn(point) {
    const to = [point.e + this.#offset[0], point.n + this.#offset[1]], [x, y] = this.#isCorner ? this.snap(point, to, new Set(this.lifted)) : to, dx = x - this.#from[0], dy = y - this.#from[1];
    this.convert = dx || dy ? ([px, py]) => [px + dx, py + dy] : null;
    this.rows = [['動かす距離', meters(Math.hypot(dx, dy))], ['東西', `${dx < 0 ? '西' : '東'}へ ${meters(Math.abs(dx))}`], ['南北', `${dy < 0 ? '南' : '北'}へ ${meters(Math.abs(dy))}`]];
  }
}

/** 地物を回転：● の印を中心に回す。印は、ドラッグで好きな所へ動かせる */
export class RotateTool extends TransformTool {
  title = '地物を回転';
  label = '地物の回転';
  verb = '回し';
  hint = `地物をクリック：持ち上げる　もう一度クリック：決める（Shift で ${TURN_STEP}° ずつ）　● をドラッグ：中心を動かす　Esc・右クリック：キャンセル　`;
  #pivot = null;                     // 自分で決めた、回す中心 { features（どの地物のためのものか）, point }。同じ地物を回す間は、続けて使う
  #start = null;                     // 回し始めの向きを決める地点（中心に近すぎて、まだ決められない間は null）
  #holdsCenter = false;

  /** 回す相手：持ち上げている地物。なければ、中心を決めてある地物か、カーソルの下の地物 */
  get #subjects() { return this.lifting ? this.lifted : this.#pivot?.features ?? this.under; }

  /** 回す中心。動かしていなければ、地物の範囲の真ん中 */
  get center() {
    const features = this.#subjects;
    if (!features.length) return null;
    if (this.#pivot) return this.#pivot.point;
    const [west, south, east, north] = growBox(features.flatMap(({ box }) => [box.slice(0, 2), box.slice(2)]));
    return [(west + east) / 2, (south + north) / 2];
  }

  stop() {
    super.stop();
    this.#pivot = null;
  }

  begin(point) {
    if (!this.#pivot?.features.includes(this.lifted[0])) this.#pivot = null;
    this.#startAt(point);
  }

  #startAt(point) { this.#start = this.farness(point, this.center) > 1 ? point : null; }

  grab(at) {
    const point = this.locate(at), { center } = this;
    this.#holdsCenter = !!point && !!center && this.farness(point, center) <= 1;
    return this.#holdsCenter || super.grab(at);
  }

  drag(at, ev) {
    if (!this.#holdsCenter) { super.drag(at, ev); return; }
    const point = this.locate(at);
    if (!point) return;
    this.#pivot = { features: this.#subjects, point: this.snap(point, [point.e, point.n]) };
    this.#start = this.convert = null;                     // 持ち上げているときは、新しい中心で、はじめから回し直す
    this.rows = [];
    this.show();
  }

  drop(done) {
    if (!this.#holdsCenter) { super.drop(done); return; }
    this.#holdsCenter = false;
    this.view.mark('snap', null);
  }

  turn(point, { shiftKey }) {
    if (!this.#start) this.#startAt(point);
    if (!this.#start || this.farness(point, this.center) <= 1) return;           // 中心のすぐそばでは、向きが定まらない
    const [x, y] = this.center, angleOf = ({ e, n }) => Math.atan2(n - y, e - x), full = Math.PI * 2;
    let angle = angleOf(point) - angleOf(this.#start);
    angle -= Math.round(angle / full) * full;                                   // −180°〜180°
    if (shiftKey) { const step = TURN_STEP * Math.PI / 180; angle = Math.round(angle / step) * step; }
    const cos = Math.cos(angle), sin = Math.sin(angle), degree = angle * 180 / Math.PI;
    this.convert = angle ? ([px, py]) => [x + (px - x) * cos - (py - y) * sin, y + (px - x) * sin + (py - y) * cos] : null;
    this.rows = [['回す角度', `${degree > 0 ? '左' : '右'}回りに ${num(Math.abs(degree), 1)}°`]];
  }

  /** やめるのは、持ち上げているもの → 自分で決めた中心 の順 */
  escape() {
    if (super.escape()) return true;
    if (!this.#pivot) return false;
    this.#pivot = null;
    this.show();
    return true;
  }

  show() {
    if (this.#pivot && !this.#pivot.features.every((feature) => this.editor.layer.features.includes(feature))) this.#pivot = null;      // その地物が消された
    super.show();
    const { center } = this;
    this.mark('grip', center && [center], GRIP_STYLE);
  }
}
