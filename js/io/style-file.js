/**
 * スタイルファイル：レイヤの見た目の設定だけを書いたファイル。YGIS の .yml（ここで読み書きする）と、QGIS の .qml（qml.js）がある。
 *  どちらも、読むと「見た目の記録」look になる：
 *   { type：'vector' 'raster', geometry：点・線・面（ベクタだけ）, kind：ラスタの種類（.yml だけ）, opacity：レイヤの不透明度, style：見た目の設定（分かったものだけ）,
 *     rest：一覧にない値に付ける色（.qml だけ）, notes：[近い見た目に直したことの説明…], problem：この見た目が使えない理由（使えるなら、なし） }
 */
import { clamp } from '../core/format.js';
import { Problem } from '../core/problem.js';
import { RASTER_CHECKS, RASTER_KINDS } from '../layers/dem-layer.js';
import { FLOW_CHECKS } from '../layers/flow-layer.js';
import { GEOMETRY_NAMES, isNumeric, VECTOR_CHECKS } from '../layers/vector-layer.js';
import { isHexColor } from '../map/color-ramps.js';
import { decodeQml } from './qml.js';
import { decodeText } from './text.js';
import { readYaml, yamlLines } from './yaml.js';

const FORMAT = 1;                      // 書き方を変えて、前の版で読めなくなるときに上げる
const CHECKS = { ...RASTER_CHECKS, ...VECTOR_CHECKS, ...FLOW_CHECKS };
const TYPES = { dem: 'raster', photo: 'raster', vector: 'vector' }, TYPE_NAMES = { raster: 'ラスタ', vector: '点・線・面' };
const HEADER = ['# YGIS のスタイルファイル（レイヤの見た目の設定）。文字を直すソフトで開いて、書き換えられます。', '# データと同じフォルダに、同じ名前で置くと（例：data.shp と data.yml）、読み込むときに自動で使われます。'];
/** .yml の項目の後ろに添える説明 */
const MEANINGS = {
  type: '種類：vector（点・線・面）、raster（ラスタ）', geometry: '図形：point（点）、line（線）、polygon（面）', kind: 'ラスタの種類：dem、dsm、dcm、slope、other', opacity: 'レイヤの不透明度 0〜1',
  color: '線（輪郭・縁）の色', width: '線の太さ px', fill: '中を塗るか', fillColor: '塗りの色（単一色のとき）', fillOpacity: '塗りの不透明度 0〜1', size: '点の大きさ px', heightField: '3D で点を置く高さ（標高 m）のフィールド',
  categorized: 'カテゴリ色で塗り分けるか（graded も false なら、単一色）', categoryField: 'カテゴリ色に使うフィールド', categories: '値ごとの色。上から順に、凡例に並ぶ',
  graded: '段階で塗り分けるか', gradeField: '段階に使う、数値のフィールド', topWidth: 'いちばん上の階級の線の太さ px（0 なら、どの階級も width）',
  majorField: '計曲線：標高のフィールド', majorStep: '計曲線の間隔 m', count: '地物の数を出すか', labels: 'ラベルを出すか', labelField: 'ラベルのフィールド', labelDecimals: 'ラベルの数値の小数桁数（-1 は値のまま）', labelUnit: 'ラベルの単位', labelSize: 'ラベルの大きさ px', labelColor: 'ラベルの色', labelHalo: 'ラベルにハローを付けるか', labelHaloColor: 'ハローの色', labelHaloWidth: 'ハローの幅 px',
  mode: '表示：relief（陰影＋塗り分け）、color（塗り分け）、shade（陰影）', ramp: '連続のときのカラーランプ', min: '色の範囲の最低', max: '色の範囲の最高', stops: 'ramp が own のときの色 [位置 0〜1, 色]', reversed: '色の並びを逆にするか',
  classed: '塗り分け：true（階級区分）、false（連続）', palette: '階級の色のもと', classes: '階級区分', limits: '境界の値（この値までが、1つの階級）', colors: '階級の色（境界より1つ多い）', 'classes.labels': '階級の名前（空なら、値の範囲を出す）',
  unit: '値の単位', decimals: '小数桁数（-1 は自動）', azimuth: '光の方角 °', altitude: '光の高さ °', strength: '陰影の濃さ 0〜1.5', least: '森の立体化：木とみなす高さ m', balance: '森の立体化：天然林の範囲 0〜1',
};

/** その種類のレイヤでは使わないので、.yml に書かない項目 */
const UNUSED = { point: ['topWidth', 'majorField', 'majorStep'], line: ['size', 'heightField', 'fill', 'fillColor', 'fillOpacity'], polygon: ['size', 'heightField', 'topWidth', 'majorField', 'majorStep'], dem: ['least', 'balance'], dsm: ['least', 'balance'], slope: ['least', 'balance'], other: ['least', 'balance'] };
/** 点・線・面が「段階」のときだけ書く項目 */
const GRADED = ['gradeField', 'palette', 'reversed', 'classes', 'unit', 'decimals', 'topWidth'];

/** 「森の立体化」は、3D の間だけの切り替えで、見た目の設定ではない */
export const lookOf = ({ style: { stands, ...style } }) => style;

/** レイヤの見た目 → .yml の文字 */
export function encodeStyle(layer) {
  const { type, geometry, kind, opacity } = layer, style = lookOf(layer);
  for (const key of [...(UNUSED[kind ?? geometry] ?? []), ...(type === 'vector' && !style.graded ? GRADED : [])]) delete style[key];
  for (const key of ['categories', 'stops', 'heightField']) if (!style[key]?.length) delete style[key];           // 空のものは、書かない
  const data = { app: 'YGIS', format: FORMAT, version: self.YGIS_VERSION, type: TYPES[type], ...(type === 'vector' ? { geometry } : { kind }), opacity, style };
  return `${[...HEADER, ...yamlLines(data, MEANINGS)].join('\n')}\n`;
}

/** .yml の文字 → 見た目の記録。YGIS のスタイルファイルでなければ null */
function decodeStyle(text) {
  if (!/^\s*app\s*:\s*["']?YGIS\b/m.test(text)) return null;
  const { type, geometry, kind, opacity, format, version, style } = readYaml(text);
  if (format > FORMAT) return { type, notes: [], problem: `新しい版の YGIS（Ver.${version}）で保存されたファイルです。ページを再読み込みしてください。` };
  const { categories, ...look } = style ?? {};
  if (Array.isArray(categories)) look.categories = categories.map((item) => ({ ...item, value: String(item?.value ?? ''), ...(item?.label && { label: String(item.label) }) }));      // 引用符のない数字や空欄も、値として読む
  return { type, geometry, kind: Object.hasOwn(RASTER_KINDS, kind ?? '') ? kind : null, opacity, style: look, notes: [] };
}

/** スタイルファイル（.yml か .qml）を読む → 見た目の記録（スタイルファイルではないものは null。壊れているものはエラー） */
export async function readStyleFile(file) {
  const text = decodeText(new Uint8Array(await file.arrayBuffer()));
  return /\.qml$/i.test(file.name) ? decodeQml(text) : decodeStyle(text);
}

/** レイヤ layer で使える設定だけを取り出す → { style, refused：使えなかった項目の名前 }。saved：ファイルに書かれていた、見た目の設定 */
export function usableStyle(layer, saved) {
  const isGood = ([key, value]) => typeof value === typeof layer.style[key] && !Number.isNaN(value) && (!/color$/i.test(key) || isHexColor(value)) && (CHECKS[key]?.(value) ?? true);
  const known = Object.entries(saved ?? {}).filter(([key]) => Object.hasOwn(layer.style, key)), good = known.filter(isGood);
  return { style: Object.fromEntries(good), refused: known.filter((entry) => !good.includes(entry)).map(([key]) => key) };
}

/** 見た目の記録を、レイヤに合わせる → { style, opacity, notes }。使えないものなら、理由を持つエラー */
export function fitLook(layer, look) {
  const { type, geometry, problem } = look, mine = TYPES[layer.type], opacity = Number.isFinite(look.opacity) ? clamp(look.opacity, 0, 1) : layer.opacity;
  if (type && type !== mine) throw new Problem(`${TYPE_NAMES[type] ?? type}用のスタイルなので、${TYPE_NAMES[mine]}のレイヤには使えません。`);
  if (layer.type === 'photo') return { style: null, opacity, notes: [] };         // 写真の見た目は、不透明度だけ
  if (problem) throw new Problem(problem);
  if (geometry && geometry !== layer.geometry) throw new Problem(`「${GEOMETRY_NAMES[geometry] ?? geometry}」用のスタイルなので、「${GEOMETRY_NAMES[layer.geometry]}」のレイヤには使えません。`);
  const { style, refused } = usableStyle(layer, look.style), notes = [...look.notes];
  if (refused.length) notes.push(`読み取れない値は、今の設定のままです：${refused.join('、')}`);
  delete style.stands;
  if (style.classes) { const { limits, colors, labels } = style.classes; style.classes = { limits, colors, ...(labels?.some(Boolean) && { labels }) }; }
  if (mine === 'vector') fitFields(layer, look, style, notes);
  else if ((style.min ?? layer.style.min) >= (style.max ?? layer.style.max)) { delete style.min; delete style.max; }
  return { style, opacity, notes };
}

/** フィールド（属性の列）の名前と値を、レイヤのデータに合わせる */
function fitFields(layer, { rest }, style, notes) {
  const { fields, features } = layer, columnOf = (name) => fields.findIndex((field) => field.name === name);
  if (style.labels && columnOf(style.labelField) < 0 && style.labelField) {
    notes.push(`フィールド「${style.labelField}」がないため、ラベルは非表示です`);
    Object.assign(style, { labels: false, labelField: '' });
  }
  if (style.majorField && columnOf(style.majorField) < 0) style.majorField = '';
  if (columnOf(style.heightField) < 0) delete style.heightField;                    // 点を置く高さは、そのフィールドがあるときだけ変える
  if (style.graded) style.categorized = false; else if ('categorized' in style) style.graded = false;       // 塗り分け方は、どれか1つ（段階のない版のファイルには、graded がない）
  if (style.graded && columnOf(style.gradeField) < 0) {
    notes.push(`フィールド「${style.gradeField ?? ''}」がないため、単一色で表示しています`);
    Object.assign(style, { graded: false, gradeField: '' });
  }
  if (!style.categorized) return;
  const column = columnOf(style.categoryField);
  if (column < 0) {
    notes.push(`フィールド「${style.categoryField ?? ''}」がないため、単一色で表示しています`);
    Object.assign(style, { categorized: false, categoryField: '', categories: [] });
    return;
  }
  const isNumber = isNumeric(fields[column]), same = (value) => (isNumber && value.trim() && Number.isFinite(+value) ? String(+value) : value);      // 「1.0」と「1」を、同じ値とみなす
  const items = new Map();
  for (const item of style.categories ?? []) if (!items.has(same(item.value))) items.set(same(item.value), { ...item, value: same(item.value) });
  const missing = [...new Set(features.map(({ values }) => String(values[column] ?? '')))].filter((value) => !items.has(value));
  if (rest) missing.forEach((value) => items.set(value, { value, color: rest }));
  else if (missing.length) notes.push(`自動で色を付けた値：${missing.slice(0, 5).map((value) => value || '（空欄）').join('、')}${missing.length > 5 ? ` など ${missing.length} 種類` : ''}`);
  style.categories = [...items.values()];
}
