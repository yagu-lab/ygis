/**
 * 地物の集まり：点・線・面のレイヤのデータ本体。複製したレイヤは同じものを共有し、編集はどのレイヤにも同時に表れる。
 *  features = [{ source（元の座標の図形。空なら null）, shape（地図の座標系の図形）, box（範囲）, values（属性の値の並び） }]
 *  変更は必ず change() を通す。前後の状態を覚えておき、「元に戻す」「やり直す」と、保存が必要かの判断に使う。
 */
import { isSameFrame, transformer } from '../core/crs.js';
import { growBox, linesOf, mapPoints } from '../core/geometry.js';

export class FeatureSet {
  #done = [];                     // 行った操作（新しいものほど後ろ）
  #undone = [];                   // 元に戻した操作
  #mapEpsg = null;
  revision = 0;                   // 内容が変わるたびに増える番号
  crsAssumed = false;             // 座標系の情報がないファイルで、YGIS が仮に決めたものか（レイヤパネルに「？」を出す）

  /**
   * set = { geometry, fields, features: [{ shape, values }], extra（'Z' 'M'：この版では書き戻せない値を持つ）, encoding, mixed（ほかの種類の図形も入ったファイルか）, damage（ファイルが壊れていて、読み取れなかったものがあるときの説明）, notes（読み込んだときに、1度だけ知らせること） }
   * source：元ファイルへの参照（open-files.js）、decode：属性を、別の文字コードで読み直す関数（open-files.js。YGIS が書いたあとのファイルや、選び直す必要のない形式では null）
   */
  constructor(set, epsg, source = null, decode = null) {
    const { geometry, fields, features, extra = '', encoding = null, mixed = false, damage = '', notes = [] } = set;
    Object.assign(this, { geometry, fields, extra, encoding, mixed, damage, notes, epsg, source, decode });
    this.features = features.map(({ shape, values }) => ({ source: shape && closeRings(geometry, shape), values }));
    this.sourceExtent = joinBoxes(this.features.map((f) => boxOf(geometry, f.source)));      // 元ファイルの座標での範囲（座標系の見当をつけるため）
  }

  /** 保存していない変更があるか */
  get dirty() { return this.#done.length > 0; }
  get canUndo() { return this.#done.at(-1)?.label ?? ''; }
  get canRedo() { return this.#undone.at(-1)?.label ?? ''; }

  /** 同じ内容の、別の集まり（編集しても、元には影響しない） */
  copy() {
    const { geometry, fields, extra, encoding, mixed, damage, epsg, source, decode } = this;
    return Object.assign(new FeatureSet({ geometry, fields, extra, encoding, mixed, damage, features: this.features.map((f) => ({ shape: f.source, values: f.values })) }, epsg, source, decode), { crsAssumed: this.crsAssumed });
  }

  /** 地図の座標系 epsg に変換する */
  projectTo(epsg) {
    this.#mapEpsg = epsg;
    const convert = transformer(this.epsg, epsg), isSame = isSameFrame(this.epsg, epsg);
    for (const feature of this.features) {
      feature.shape = feature.source && (isSame ? feature.source : closeRings(this.geometry, mapPoints(this.geometry, feature.source, convert)));       // 座標が同じなら、同じ図形を使い、メモリを節約する
      feature.box = boxOf(this.geometry, feature.shape);
    }
    this.#measure();
  }

  /** 元ファイルの座標系を選び直す（座標の数字はそのままで、読み方だけが変わる）。保存していない変更がないときだけ使える */
  declareCrs(epsg) {
    Object.assign(this, { epsg, crsAssumed: false });
    this.projectTo(this.#mapEpsg);
  }

  /** 内容が変わったあとの整え */
  #measure() {
    this.extent = joinBoxes(this.features.map((f) => f.box));
    this.revision++;
  }

  // ---- 変更 ----

  /** touched の地物に対する work を、1つの操作として行う。work の中では、配列を書き換えずに新しいものと入れ替えること */
  change(label, touched, work) {
    const state = () => ({ fields: this.fields, features: this.features, parts: touched.map(({ source, shape, box, values }) => ({ source, shape, box, values })) });
    const before = state();
    work();
    this.#done.push({ label, touched, before, after: state(), mapEpsg: this.#mapEpsg });
    this.#undone = [];
    this.#measure();
  }

  undo() { return this.#step(this.#done, this.#undone, 'before'); }
  redo() { return this.#step(this.#undone, this.#done, 'after'); }

  /** 操作を1つ戻す・進める → その操作（なければ undefined） */
  #step(from, to, side) {
    const action = from.pop();
    if (!action) return undefined;
    to.push(action);
    const { fields, features, parts } = action[side];
    Object.assign(this, { fields, features });
    action.touched.forEach((feature, i) => Object.assign(feature, parts[i]));
    if (action.mapEpsg === this.#mapEpsg) this.#measure(); else this.projectTo(this.#mapEpsg);      // 操作のあとで、地図の座標系が変わっている
    return action;
  }

  /** 保存していない変更をすべて捨てる */
  revert() {
    while (this.undo());
    this.#undone = [];
  }

  /** 元の座標系を、いまの地図の座標系に変える（シェイプファイルの .prj に書けない座標系だったものを、保存するとき） */
  adoptMapCrs() {
    this.epsg = this.#mapEpsg;
    for (const feature of this.features) feature.source = feature.shape;
  }

  /** いまの内容を保存した印を付ける（QGIS と同じく、保存より前には戻せない）。source：保存したファイルへの参照 */
  markSaved(source) {
    Object.assign(this, { source, decode: null });
    this.#done = [];
    this.#undone = [];
  }

  /** 属性を読み直したあとの整え：やり直せる操作（読み直す前の文字が入っている）を忘れる */
  renew() {
    this.#undone = [];
    this.#measure();
  }

  // ---- 操作の種類ごとの変更 ----

  /**
   * 地物の書き換え・追加・削除を、まとめて1つの操作として行う → 加えた地物
   * shapes = [[地物, 新しい図形（地図の座標）]…]、values = [[地物, 新しい値の並び]…]、add = [{ shape, values }…]、remove = [地物…]
   */
  edit(label, { shapes = [], values = [], add = [], remove = [] }) {
    const added = add.map((item) => ({ source: null, shape: null, box: null, values: item.values })), gone = new Set(remove);
    this.change(label, [...new Set([...shapes, ...values].map(([feature]) => feature)), ...added], () => {
      const originals = this.#originals(shapes.length ? [...shapes.map(([feature]) => feature), ...remove] : []);
      for (const [feature, shape] of shapes) this.#place(feature, shape, originals);
      for (const [feature, row] of values) feature.values = row;
      added.forEach((feature, i) => { if (add[i].shape) this.#place(feature, add[i].shape, originals); });
      this.features = [...(gone.size ? this.features.filter((f) => !gone.has(f)) : this.features), ...added];
    });
    return added;
  }

  /** column 番目のフィールドの値を書き換える。values：features と同じ並びの、新しい値 */
  setValues(features, column, values) {
    this.change('属性の変更', features, () => features.forEach((feature, i) => {
      feature.values = this.fields.map((_, k) => (k === column ? values[i] : feature.values[k] ?? null));
    }));
  }

  addField(field) {
    const { features } = this;
    this.change('フィールドの追加', features, () => {
      const count = this.fields.length;
      this.fields = [...this.fields, field];
      features.forEach((feature) => { feature.values = [...Array.from({ length: count }, (_, k) => feature.values[k] ?? null), null]; });
    });
  }

  /** columns 番目（いくつでも）のフィールドを、値ごと取り除く */
  removeFields(columns) {
    const { features } = this, keep = (_, k) => !columns.includes(k);
    this.change('フィールドの削除', features, () => {
      const every = this.fields.map((_, k) => k);
      this.fields = this.fields.filter(keep);
      features.forEach((feature) => { feature.values = every.map((k) => feature.values[k] ?? null).filter(keep); });
    });
  }

  /** 地図の座標の点（配列そのもの）→ 元ファイルの座標の点 */
  #originals(features) {
    const { geometry } = this, known = new Map();
    for (const { shape, source } of features) {
      if (!shape) continue;
      const points = pointsOf(geometry, source);
      pointsOf(geometry, shape).forEach((point, i) => known.set(point, points[i]));
    }
    return known;
  }

  /** 地図の座標系の図形を入れる。動かしていない点（originals にある、同じ配列）は、元ファイルの座標をそのまま残す */
  #place(feature, shape, originals) {
    const { geometry } = this, back = transformer(this.#mapEpsg, this.epsg);
    feature.shape = closeRings(geometry, shape);
    feature.source = mapPoints(geometry, feature.shape, (point) => originals.get(point) ?? back(point));
    feature.box = boxOf(geometry, shape);
  }
}

const pointsOf = (geometry, shape) => shape.flat({ point: 0, line: 1, polygon: 2 }[geometry]);

/** 図形を囲む範囲（空の図形は null） */
const boxOf = (geometry, shape) => shape && (geometry === 'point' ? growBox(shape) : linesOf(geometry, shape).reduce((box, line) => growBox(line, box), undefined));

/** 範囲の一覧をすべて含む範囲（なければ null） */
function joinBoxes(boxes) {
  const list = boxes.filter(Boolean);
  return list.length ? list.reduce((all, [west, south, east, north]) => growBox([[west, south], [east, north]], all)) : null;
}

/** 面の輪を閉じる：始点と終点を、同じ1つの点（同じ配列）にそろえる */
function closeRings(geometry, shape) {
  if (geometry !== 'polygon') return shape;
  return shape.map((polygon) => polygon.map((ring) => {
    const first = ring[0], last = ring.at(-1);
    return first[0] === last[0] && first[1] === last[1] ? ring.with(-1, first) : [...ring, first];
  }));
}
