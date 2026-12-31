/** ベクタレイヤ（点・線・面）：地物の集まり（FeatureSet）と、その見た目の設定。複製は、同じ地物の集まりを別の見た目で表示する */
import { fixed, unitAfter, within } from '../core/format.js';
import { isClasses, isPalette, paletteClasses } from '../map/color-ramps.js';
import { dressClasses, isCategories, OTHER_COLOR, splitByClass, splitByValue, withColors } from './categories.js';
import { MOST_DECIMALS, UNIT_LENGTH } from './dem-layer.js';
import { LayerNode } from './layer-node.js';

/** 初めの見た目。線は、どのレイヤも同じ灰色。塗り（面と点）は、レイヤごとに違う色 fillColor */
const firstStyle = (fillColor) => ({
  color: '#6e6e6e',               // 線の色（面の輪郭・点の縁も）
  width: 1.5,                     // 線の太さ px（面と点は、0 なら線なし）
  fill: true,                     // 塗るか（面と点）
  fillColor,                      // 塗りの色
  fillOpacity: 1,                 // 塗りの不透明度
  size: 9,                        // 点の大きさ px（縁を含めた直径）
  heightField: '',                // 3D で点を置く高さ（標高 m）の入ったフィールドの名前（空なら、地面の上）
  categorized: false,             // 「カテゴリ色」で塗り分けるか（これも graded も false なら単一色）
  categoryField: '',              // 塗り分けに使うフィールドの名前
  categories: [],                 // 値ごとの色 [{ value, color, label（凡例に出す名前。なければ、値をそのまま出す） }]。並びは、凡例の並び。複製したレイヤと使い回しているので、書き換えずに作り直す
  graded: false,                  // 「段階」で塗り分けるか
  gradeField: '',                 // 段階に使う、数値のフィールドの名前
  palette: 'water',               // 段階の色のもと（color-ramps.js の PRESETS か RAMPS）
  reversed: false,                // 段階の色の並びを、逆にするか
  classes: paletteClasses('water', { limits: [1, 2, 3, 4] }),      // 段階の、境界の値と色（ラスタの階級区分と同じ形）
  unit: '',                       // 凡例と段階の一覧で、値のうしろに付ける文字
  decimals: -1,                   // 凡例と段階の一覧に出す、小数のけた数（-1 なら自動）
  topWidth: 0,                    // 線のレイヤの段階で、いちばん上の階級の線の太さ px（0 なら、どれも width）
  majorField: '',                 // 等高線：標高の入ったフィールドの名前（空なら、線はすべて同じ太さ）
  majorStep: 0,                   // 等高線：この標高ごとに太く描く m（計曲線）
  count: false,                   // レイヤパネルの名前の後ろに、地物の数を出すか
  labels: false,                  // ラベル（属性の文字）を地図に出すか
  labelField: '',                 // ラベルに使うフィールドの名前（空なら、1つ目のフィールド）
  labelDecimals: -1,              // ラベルの数値の、小数のけた数（-1 なら、値のまま）
  labelUnit: '',                  // ラベルの値のうしろに付ける文字
  labelSize: 13,                  // ラベルの文字の大きさ px
  labelColor: '#1c1c1c',
  labelHalo: true,                // ラベルの文字を縁取るか（ハロー）
  labelHaloColor: '#ffffff',
  labelHaloWidth: 1.5,            // 縁取りの幅 px（文字の外側へ、はみ出す長さ）
});

const COLORS = ['#d7301f', '#1f78b4', '#e6820e', '#6a3d9a', '#0b8f6a', '#c2187a', '#7a5a12'];
let nextColor = 0;

export class VectorLayer extends LayerNode {
  type = 'vector';
  #split = null;                  // カテゴリに分けた結果 { key（何を分けたものか）, groups: 値 → { value, features } }

  constructor(name, data) {
    super();
    this.name = name;
    this.data = data;
    this.style = firstStyle(data.geometry === 'line' ? COLORS[0] : COLORS[nextColor++ % COLORS.length]);
  }

  /** 初めの見た目に戻す（塗りの色と、点を置く高さはそのまま） */
  resetStyle() {
    const { fillColor, heightField } = this.style;
    Object.assign(this.style, firstStyle(fillColor), { heightField });
  }

  get geometry() { return this.data.geometry; }     // 'point' 'line' 'polygon'
  get fields() { return this.data.fields; }
  get features() { return this.data.features; }
  get source() { return this.data.source; }
  get extent() { return this.data.extent; }
  get sourceExtent() { return this.data.sourceExtent; }
  get epsg() { return this.data.epsg; }             // 元ファイルの座標系
  set epsg(epsg) { this.data.epsg = epsg; }
  get fileName() { return this.source.files[0].name; }

  /**
   * 塗り分けの一覧 [{ value, color, label, features, width（段階のときの、線の太さ） }]。並びは、凡例の並び。単一色のときと、選んだフィールドがなくなったときは null
   *  カテゴリ色：style.categories の順（「そのほか」は最後）。新しく現れた値には、ここで色を割り当てる　／　段階：小さい階級から順
   */
  get categories() {
    const { style, fields, data } = this, { graded } = style, wanted = graded ? style.gradeField : style.categorized ? style.categoryField : null, column = fields.findIndex(({ name }) => name === wanted);
    if (column < 0) return null;
    const key = `${data.revision}/${column}/${graded ? style.classes.limits : ''}`;
    if (this.#split?.key !== key) this.#split = { key, groups: new Map((graded ? splitByClass(data.features, column, style.classes) : splitByValue(data.features, column)).map((group) => [group.value, group])) };
    const { groups } = this.#split;
    if (graded) return dressClasses([...groups.values()], style);
    style.categories = withColors(style.categories, [...groups.keys()]);
    return [...style.categories, { value: null, color: OTHER_COLOR }].filter(({ value }) => groups.has(value)).map((item) => ({ ...groups.get(item.value), ...item }));
  }

  /** レイヤを表す色（線はその線の色、点と面は塗りの色）。feature：カテゴリ色のときに、その地物の色を見る */
  colorOf(feature = null) {
    const { line, fill } = colorsOf(this, feature && this.categories?.find(({ features }) => features.includes(feature)));
    return hasFill(this) ? fill : line;
  }

  duplicate() {
    const { name, data, style, opacity, credit } = this;
    return Object.assign(new VectorLayer(name, data), { style: { ...style }, opacity, credit });
  }
}

/** 数値のフィールドか */
export const isNumeric = ({ type }) => 'NFIBO'.includes(type);
/** 整数だけを入れられるフィールドか（小数のけた数が決まっていないものは、小数も入る） */
export const isWhole = ({ type, length, decimals }) => type === 'I' || (length > 0 && !decimals && type !== 'B' && type !== 'O');

const FIELD_KEYS = ['heightField', 'categoryField', 'gradeField', 'majorField', 'labelField'];
/** 見た目 style の中の、フィールドの名前を、書き出したときの名前に合わせる。renamed = [[元の名前, 書き出した名前]…] */
export const renameFields = (style, renamed) => ({ ...style, ...Object.fromEntries(FIELD_KEYS.flatMap((key) => renamed.filter(([from]) => from === style[key]).map(([, to]) => [key, to]))) });

/** 3D で点を置く高さを調べる関数：地物 → 標高 m（値がなければ null）。どの点も地面の上に置くレイヤなら、null */
export function heightsOf({ geometry, fields, style }) {
  const column = geometry === 'point' && style.heightField ? fields.findIndex(({ name }) => name === style.heightField) : -1;
  if (column < 0) return null;
  return ({ values }) => {
    const value = values[column], height = value === null || value === '' ? NaN : Number(value);
    return Number.isFinite(height) ? height : null;
  };
}

/** 塗る所があるか */
export const hasFill = ({ geometry, style }) => geometry !== 'line' && style.fill;
/** 描く色 { line, fill }。カテゴリの色は、塗る所があれば塗りに、なければ線に付ける */
export function colorsOf(layer, category) {
  const { color, fillColor } = layer.style, filled = hasFill(layer);
  return { line: category && !filled ? category.color : color, fill: category && filled ? category.color : fillColor };
}

/** 線の太さ px。category：段階のときに、その1つ */
export const widthOf = ({ style }, category) => category?.width ?? style.width;
/** いちばん太い線の太さ px */
export const widestOf = ({ style: { width, graded, topWidth } }) => (graded ? Math.max(width, topWidth) : width);
/** ラベルに出す文字。text：属性の値を文字にしたもの */
export function labelText({ labelDecimals, labelUnit }, value, text) {
  if (!text) return '';
  return `${typeof value === 'number' && labelDecimals >= 0 ? fixed(value, labelDecimals) : text}${unitAfter(labelUnit)}`;
}

const isDecimals = (value) => Number.isInteger(value) && value >= -1 && value <= MOST_DECIMALS, isUnit = (value) => value.length <= UNIT_LENGTH;
/** ファイルに記録されていた見た目の設定が、いまの版で使えるものかを調べる関数 */
export const VECTOR_CHECKS = { categories: isCategories, palette: isPalette, classes: (value) => isClasses(value ?? undefined), unit: isUnit, decimals: isDecimals, topWidth: within(0, 50), labelDecimals: isDecimals, labelUnit: isUnit, width: within(0, 50), size: within(1, 100), fillOpacity: within(0, 1), majorStep: within(0, Infinity), labelSize: within(4, 100), labelHaloWidth: within(0, 20) };
export const GEOMETRY_NAMES = { point: '点', line: '線', polygon: '面' };
