/**
 * 水文解析の受け付け：どの DEM の、どの範囲を、どの細かさで使うかを決め、計算（js/analysis/flow-worker.js）を頼む。
 *  流向と集水面積は、一度計算したら覚えておくので、同じ DEM なら、2回目からの注文にはすぐ答える。DEM がなくなるか、別の DEM に替えると、忘れる。
 *  知らせる出来事：'change'（DEM・解析範囲・細かさ・設定が変わった）
 */
import { areaOf, areNeighbors, finestOf, frameOf, gridAround, lay } from '../analysis/mosaic.js';
import { framed } from '../analysis/watershed.js';
import { Emitter } from '../core/emitter.js';
import { short } from '../core/format.js';
import { inBox, nearestOnLine } from '../core/geometry.js';
import { Problem } from '../core/problem.js';
import { getSetting, setSetting } from '../core/settings.js';
import { breather } from '../core/turns.js';
import { NODATA } from '../io/dem-format.js';
import { hasHeights } from '../layers/dem-layer.js';
import { isValleys, leastOfValleys } from '../processing/hydrology.js';
import { FlowRange } from './flow-range.js';

const KEY = 'hydrology';
const MOST_CELLS = 6e7, EASY_CELLS = 2e7;        // 計算できるセルの数の上限と、初めに選ぶ細かさのめやす
const FIELD_CELLS = 6e6;                         // 水の流れの表示に使う表の、セルの数の上限
const COARSEST = 16;                             // 選べる細かさは、元のセルのこの倍数まで
const ALL = 'all';                               // 「DEM をつなげて使う」を表す名前
/** 設定の初めの値：least 谷線とみなす集水面積 ha、snaps・reach 近くの谷線に合わせるかと、その距離 m、discharge 流量も求めるか、rain 雨の強さ mm/h、runoff 流出係数 */
const DEFAULTS = { least: 0.5, snaps: true, reach: 10, discharge: false, rain: null, runoff: null };

const NOT_COVERED = '解析範囲に、DEM がありません。';

/** 範囲の外を抜いて計算するときの、範囲（表の全体で計算するなら null） */
const cutOf = ({ shape }) => (shape && !shape.whole ? shape : null);
const sameSource = (a, b) => a.scale === b.scale && cutOf(a)?.key === cutOf(b)?.key && a.rasters.length === b.rasters.length && a.rasters.every((raster, i) => raster === b.rasters[i]);

/** 選べる細かさ [{ scale（いちばん細かい DEM のセルの何倍か）, cell（セルの大きさ m）, count（セルの数） }]（細かい順）。box：この範囲の中だけで計算するとき */
function scalesOf(rasters, box) {
  const { rx, ry, tables } = finestOf(rasters), area = areaOf(frameOf(rasters, box));
  const all = tables.filter(({ scale, w, h }) => scale <= COARSEST && w > 2 && h > 2).map(({ scale }) => ({ scale, cell: Math.max(rx, ry) * scale, count: area / (rx * ry * scale ** 2) })), usable = all.filter(({ count }) => count <= MOST_CELLS);
  return usable.length ? usable : all.slice(-1);
}
const easiest = (scales, limit) => (scales.find(({ count }) => count <= limit) ?? scales.at(-1)).scale;

/** source の DEM（前のものほど優先）を1枚につなげた標高の表。scale：いちばん細かい DEM のセルの、何倍の大きさにするか。範囲の外を抜くときは、その範囲を囲む所だけにする → Watershed に渡す grid */
async function gridOf(source, progress) {
  const { rasters, scale } = source, cut = cutOf(source), only = cut?.polygons, base = finestOf(rasters), frame = frameOf(rasters, cut?.box);
  if (!areaOf(frame)) throw new Problem(NOT_COVERED);
  const { left, top, w, h, ...grid } = gridAround(base, frame, scale);                 // 升目は、いちばん細かい DEM にそろえる
  if (rasters.length === 1) {
    const table = base.tables.find((each) => each.scale === scale), wide = Math.min(w, table.w - left), tall = Math.min(h, table.h - top);
    return { ...grid, z: framed(table.data, wide, tall, top * table.w + left, table.w), w: wide, h: tall, only };
  }
  const z = new Float32Array((w + 2) * (h + 2)).fill(NODATA), rest = breather(progress);
  await lay(rasters, { ...grid, w, h }, z, { start: w + 3, stride: w + 2 }, (ratio) => rest('DEM をつなげています', ratio));
  return { ...grid, z, w, h, only };
}

/** 計算をする裏側（Web Worker）1つ */
class Engine {
  isStopped = false;
  #worker = new Worker(new URL('../analysis/flow-worker.js', import.meta.url), { type: 'module' });
  #waiting = new Map();                // 注文の番号 → { resolve, reject, onProgress }
  #last = 0;
  #limit = '';                         // いま答えを限っている、解析範囲の名前（空なら全体）

  constructor() {
    this.#worker.onerror = () => this.stop(new Problem('計算を始められませんでした。ページを再読み込みしてください。'));
    this.#worker.onmessage = ({ data: { id, type, value, message, text, ratio } }) => {
      const order = this.#waiting.get(id);
      if (type === 'progress') { order.onProgress?.(text, ratio); return; }
      this.#waiting.delete(id);
      if (type === 'done') order.resolve(value); else order.reject(new Problem(message));
    };
  }

  /** 注文する → 答え。progress = { onProgress(文字, 0〜1), signal }（中止すると、裏側ごと止まる） */
  async ask(type, options = {}, { onProgress, signal } = {}, transfer = []) {
    if (this.isStopped) throw new DOMException('中止しました', 'AbortError');
    const id = ++this.#last, stop = () => this.stop(signal.reason);
    signal?.addEventListener('abort', stop);
    return new Promise((resolve, reject) => {
      this.#waiting.set(id, { resolve, reject, onProgress });
      this.#worker.postMessage({ id, type, options }, transfer);
    }).finally(() => signal?.removeEventListener('abort', stop));
  }

  stop(reason) {
    this.isStopped = true;
    this.#worker.terminate();
    this.#waiting.forEach(({ reject }) => reject(reason));
    this.#waiting.clear();
  }

  /** 解析範囲 shape（null なら全体）の中だけで答えてもらう。範囲は、前の注文と違うときだけ、注文のすぐ前に送る（注文は、送った順に片づく） */
  async askWithin(shape, type, options, progress) {
    const key = shape?.key ?? '', sent = key === this.#limit ? null : this.ask('limit', { polygons: shape?.polygons ?? null });
    this.#limit = key;
    try {
      const [value] = await Promise.all([this.ask(type, options, progress), sent]);
      return value;
    } catch (error) {
      this.#limit = null;                                      // 範囲がうまく送れていないかもしれないので、次の注文で、また送る
      throw error;
    }
  }

  /** source の DEM で、流向と集水面積までを用意する */
  async prepare(source, progress) {
    const grid = await gridOf(source, progress), { z, only, ...frame } = grid;
    await this.ask('prepare', { grid }, progress, [z.buffer]);
    this.#limit = cutOf(source)?.key ?? '';
    return frame;
  }
}

export class Hydrology extends Emitter {
  settings = { ...DEFAULTS, ...getSetting(KEY, {}) };
  #choice = null;                      // 使う DEM：レイヤの uid か ALL（null なら、おまかせ）
  #scale = null;                       // 計算の細かさ（null なら、おまかせ）
  #points = null;                      // 集水域を一括で求める、点のレイヤ（null なら、おまかせ）
  #prepared = null;                    // 用意のできているもの { source, engine, ready（用意が終わるのを待つもの → 表の枠）, isReady }
  #turn = null;                        // いま行っている用意 { state, done（終わるのを待つもの） }
  #sketch = null;                      // 「谷線」の小窓で見ている、一時的な谷線のレイヤ（js/app/stream-preview.js。なければ null）

  /** begin(失敗したときの見出し, 作業)：進み具合と「中止」ボタンを出しながら作業する（main.js） */
  constructor(project, selection, begin) {
    super();
    Object.assign(this, { project, begin });
    this.range = new FlowRange({ project, selection, onChange: () => this.emit('change') });
    const review = () => {
      if (this.#prepared && !this.#prepared.source.rasters.every((raster) => project.layers.includes(raster))) this.#forget();
      this.emit('change');
    };
    project.on('layers', review);
    project.on('ground', review);
  }

  #forget() {
    this.#prepared.engine.stop(new DOMException('中止しました', 'AbortError'));
    this.#prepared = null;
  }

  set(changes) {
    Object.assign(this.settings, changes);
    setSetting(KEY, this.settings);
    this.emit('change');
  }

  // ---- 使う DEM ----

  /** 選べる DEM [{ key, label, rasters }]。となり合う DEM が何枚もあれば、つなげたものを先頭に置く */
  get choices() {
    const { ground, layers } = this.project, own = layers.filter(hasHeights), singles = own.filter(({ raster }, i) => own.findIndex((layer) => layer.raster === raster) === i);
    const joined = ground.length > 1 ? [{ key: ALL, label: `DEM をつなげて使う（${ground.length} 枚）`, rasters: ground }] : [], list = singles.map((layer) => ({ key: layer.uid, label: layer.name, rasters: [layer] }));
    return areNeighbors(ground) ? [...joined, ...list] : [...list.toSorted((a, b) => ground.includes(b.rasters[0]) - ground.includes(a.rasters[0])), ...joined];
  }

  /** いま選んでいる DEM { key, label, rasters }（DEM がなければ null） */
  get choice() {
    const { choices } = this;
    return choices.find(({ key }) => key === this.#choice) ?? choices[0] ?? null;
  }

  choose(key) {
    this.#choice = key;
    this.#scale = null;
    this.emit('change');
  }

  /** 解析範囲の外を抜いて計算するか（抜くと、表の端は、解析範囲の境になる） */
  get isCut() { return !!cutOf({ shape: this.range.spec }); }

  /** 選べる細かさ [[scale, 文字]] */
  get scales() {
    const { source } = this;
    return source ? scalesOf(source.rasters, cutOf(source)?.box).map(({ scale, cell }) => [scale, scale > 1 ? `${short(cell)} m に平均` : `DEM のまま（${short(cell)} m）`]) : [];
  }

  /** 計算に使うもの { rasters, scale, shape（解析範囲。FlowRange の shapeOf）, name }（DEM がなければ null） */
  get source() {
    const { choice, range } = this;
    if (!choice) return null;
    const { rasters } = choice, shape = range.shapeOf(range.spec), scales = scalesOf(rasters, cutOf({ shape })?.box);
    return { rasters, scale: scales.some(({ scale }) => scale === this.#scale) ? this.#scale : easiest(scales, EASY_CELLS), shape, name: rasters[0].name };
  }

  /** 計算の結果が変わるときに変わる名前（DEM・細かさ・解析範囲から作る） */
  get state() {
    const { source } = this;
    return source && JSON.stringify([source.rasters.map(({ uid }) => uid), source.scale, source.shape?.key, source.shape?.whole]);
  }

  refine(scale) {
    this.#scale = scale;
    this.emit('change');
  }

  // ---- 一括で求める点 ----

  /** 選べる点のレイヤ */
  get pointLayers() { return this.project.layers.filter(({ type, geometry }) => type === 'vector' && geometry === 'point'); }

  /** 選んでいる点のレイヤ（決めていなければ、レイヤパネルで選んでいるもの。なければ一番上のもの。1枚もなければ null） */
  get points() {
    const { pointLayers: list, project: { selected } } = this;
    return [this.#points, selected].find((layer) => list.includes(layer)) ?? list[0] ?? null;
  }

  choosePoints(layer) {
    this.#points = layer;
    this.emit('change');
  }

  // ---- 計算 ----

  /** いまの DEM と解析範囲の用意ができているか */
  get isReady() { const { source } = this; return !!source && !source.shape?.problem && !!this.#heldFor(source)?.isReady; }

  /** source のための、用意のできているもの（なければ null） */
  #heldFor(source) {
    const held = this.#prepared;
    return held && !held.engine.isStopped && sameSource(held.source, source) ? held : null;
  }

  /** いまの DEM と解析範囲の、流向と集水面積を用意する（できていれば、すぐ）→ 用意したもの */
  async prepare(progress) {
    const { source } = this;
    if (!source) throw new Problem('DEM が必要です。');
    if (source.shape?.problem) throw new Problem(source.shape.problem);
    if (!this.#heldFor(source)) {
      if (this.#prepared) this.#forget();
      const engine = new Engine(), made = this.#prepared = { source, engine, isReady: false };
      made.ready = engine.prepare(source, progress).then((frame) => { Object.assign(made, { frame, isReady: true }); }, (error) => {
        engine.stop(error);
        throw error;
      });
    }
    const held = this.#prepared;
    await held.ready;
    return held;
  }

  /** 用意を、進み具合を出しながら行う → できたか。用意している間に、また頼まれたら（「谷線」と「地点の集水域」を続けて押したなど）、同じ用意を待つ */
  async getReady() {
    const { state } = this;
    if (this.isReady || !state) return this.isReady;                          // DEM がなければ、用意できない
    if (this.#turn?.state !== state) this.#turn = { state, done: this.begin('水の流れを調べられませんでした', (progress) => this.prepare(progress).catch((error) => { if (this.state === state) throw error; })) };      // 途中で DEM などを替えたための中止は、知らせない
    const turn = this.#turn;
    await turn.done;
    if (this.#turn === turn) this.#turn = null;
    return this.state === state && this.isReady;
  }

  /** 注文する（flow-worker.js の JOBS）→ 答え */
  async ask(type, options, progress = {}) {
    const { shape } = this.source ?? {}, { engine } = await this.prepare(progress);
    return engine.askWithin(shape, type, options, progress);
  }

  // ---- 地点を合わせる谷線 ----

  /** 地図に見えている谷線のレイヤ（「谷線」の小窓で見ているものと、レイヤパネルで表示しているもの）。地点を合わせる先になる */
  get valleys() { return [this.#sketch, ...this.project.layers].filter((layer) => layer?.shown && isValleys(layer)); }

  /** 「谷線」の小窓で見ている谷線が変わった（なければ null） */
  setSketch(layer) {
    this.#sketch = layer;
    this.emit('change');
  }

  /**
   * 地点の一覧 points → 流出口の決め方の一覧（flow-worker.js の spot・basins に渡すもの）。近くの谷線に合わせるときは、地図に谷線が見えていれば、その線に、なければ、計算で求まる谷線に合わせる。
   * nearest：画面で数ピクセルに当たる長さ m。これより近い谷線には、設定の距離が短くても合わせる
   */
  aim(points, nearest = 0) {
    const { snaps, reach: set, least: hectares } = this.settings, reach = snaps ? Math.max(set, nearest) : 0, layers = snaps ? this.valleys : [], least = hectares * 1e4;
    if (!layers.length) return points.map((point) => ({ point, reach, least }));
    const smallest = Math.min(least, ...layers.map(leastOfValleys));
    return points.map((point) => {
      let best = { distance: reach };
      for (const { features } of layers) for (const { shape, box } of features) if (box && inBox(point, box, best.distance)) for (const line of shape) { const near = nearestOnLine(point, line); if (near.distance <= best.distance) best = near; }
      return { point, reach, least: best.point ? smallest : Infinity, onLine: best.point };                    // 近くに線がなければ、水のよく集まる筋（Watershed の outletAt）
    });
  }

  /** 水の流れの表示に使う表 { angle, level, w, h, x0, y0, rx, ry }。spec：解析範囲。いまの用意が使えれば使い、なければ、このためだけに計算する */
  async fieldOf(rasters, spec, progress = {}) {
    const shape = this.range.shapeOf(spec);
    if (shape?.problem) throw new Problem(shape.problem);
    const source = { rasters, shape, scale: easiest(scalesOf(rasters, cutOf({ shape })?.box), FIELD_CELLS) }, held = this.#heldFor(source);
    if (held?.isReady) return { ...held.frame, ...await held.engine.askWithin(shape, 'field', {}, progress) };
    const engine = new Engine(), steady = { onProgress: () => {}, signal: new AbortController().signal, ...progress };
    try {
      const frame = await engine.prepare(source, steady);
      return { ...frame, ...await engine.askWithin(shape, 'field', {}, steady) };
    } finally {
      engine.stop(new DOMException('中止しました', 'AbortError'));
    }
  }
}
