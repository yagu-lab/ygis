/**
 * ラスタの色分け：連続（カラーランプ）・階級区分・森の色。
 *  階級区分の内容（classes）は { limits: [境界の値…], colors: ['#rrggbb'…] }。色は境界より1つ多い。値が limits[k] 以下の最初の階級の色になり、どれより大きければ最後の色になる。
 *  QGIS のスタイルで階級に名前が付いていたときだけ、labels: [名前…] もある（'' の階級は、値の範囲を名前の代わりに出す）。
 *  classes は書き換えず、変えるときは必ず作り直す（複製したレイヤどうしで、同じものを使い回しているため）。
 */
import { fixed, unitAfter } from '../core/format.js';

/** カラーランプ：低い方から高い方へ並べた色 */
export const RAMPS = {
  terrain: { label: '地形（緑→茶→白）', stops: ['#3b7a4b', '#86b061', '#e8dc9c', '#cfa163', '#94643f', '#f3eee6'] },
  soil: { label: '土（こげ茶→うす茶）', stops: ['#5d4128', '#7b5838', '#9a7350', '#b8926c', '#d3b592', '#ebdcc4'] },
  spectral: { label: '虹（青→黄→赤）', stops: ['#2b6fb3', '#63b7b5', '#bfe3a0', '#fdf3ae', '#f7ab5c', '#cf3a2b'] },
  viridis: { label: '紫→緑→黄（色覚に配慮）', stops: ['#440154', '#414487', '#2a788e', '#22a884', '#7ad151', '#fde725'] },
  canopy: { label: '樹高（低い黄緑→高い深緑）', stops: ['#b9cf6f', '#8fb352', '#63963f', '#3f7a38', '#27602f', '#174826'] },
  forest: { label: '森（濃緑→淡緑）', stops: ['#12392a', '#27644a', '#58936a', '#9cc394', '#e6f0d6'] },
  water: { label: '水（うす青→濃い青）', stops: ['#74add8', '#4d92c8', '#3277b2', '#215a90', '#143d68'] },
  gray: { label: '白黒', stops: ['#262626', '#f7f7f7'] },
};
/** ランプの名前のうち、レイヤが自分で持つ色の並び（style.stops）を表すもの。QGIS のスタイルなど、RAMPS にない色を読み込んだときに使う */
export const OWN_RAMP = 'own';
/** 階級区分のプリセット：境界の値と色の、決まった組み合わせ */
export const PRESETS = {
  tree: { label: '樹高（階級区分）', limits: [5, 10, 15, 20, 25, 30], colors: ['#2b83ba', '#80bfac', '#c7e9ad', '#ffffbf', '#fec980', '#f17c4a', '#d7191c'] },
  slope: { label: '傾斜（階級区分）', limits: [15, 25, 35, 45], colors: ['#1a9641', '#a6d96a', '#ffffc0', '#fdae61', '#d7191c'] },
};
/** 「森の立体化」の色（低い木から高い木へ）：natural 天然林（黄緑）、planted 人工林（深緑） */
const FOREST = { natural: ['#cbd08c', '#b2c06a', '#9ab056', '#86a24a', '#779742', '#6b8d3b'], planted: ['#7d9f62', '#4f7f48', '#34693a', '#255730', '#1c4a28', '#163f23'] };

export const RAMP_STEPS = 256;                         // 描画用の色の表の段階の数
export const FEWEST_CLASSES = 2, MOST_CLASSES = 12;    // 階級の数の範囲
const SOFTEN = 14;                                     // 色の折れ目が地図の上で筋に見えないよう、前後この段数を平均してなめらかにする

export const isHexColor = (text) => /^#[0-9a-f]{6}$/i.test(text);
export const rgbOf = (hex) => [1, 3, 5].map((k) => parseInt(hex.slice(k, k + 2), 16));

/** 描画用：赤・緑・青が 0〜1 */
export const unitRgb = (hex) => rgbOf(hex).map((value) => value / 255);

export const hexOf = (rgb) => `#${rgb.map((value) => Math.round(value).toString(16).padStart(2, '0')).join('')}`;

/** 2つの色を、a から b へ割合 f（0〜1）だけ寄せて混ぜた色 [赤, 緑, 青] */
function mix(a, b, f) {
  const to = rgbOf(b);
  return rgbOf(a).map((value, c) => value * (1 - f) + to[c] * f);
}

/** 等しい間隔の色の並び → [[位置（0〜1）, 色]…]（stops の形） */
const spread = (colors) => colors.map((color, k) => [k / (colors.length - 1), color]);

/** 色の並び（stops）の、位置 t（0〜1）の色 [赤, 緑, 青] */
function colorAt(stops, t) {
  const at = stops.findIndex(([place]) => place >= t), [end, color] = stops.at(at);            // 見つからない（-1）ときは、最後の色
  if (at < 1 || end === t) return rgbOf(color);
  const [start, before] = stops[at - 1];
  return mix(before, color, (t - start) / (end - start));
}

// ---- 連続（カラーランプ） ----

/** ファイルに記録されていた色の並びが、正しい形か（使っていないときは空） */
export const isStops = (list) => Array.isArray(list) && list.length !== 1
  && list.every((item, k) => Array.isArray(item) && Number.isFinite(item[0]) && item[0] >= (k ? list[k - 1][0] : 0) && item[0] <= 1 && isHexColor(item[1]));

/** 色の並び [[位置, 色]…]（低い方から高い方へ） */
export function stopsOf({ ramp, reversed, stops }) {
  const chosen = ramp !== OWN_RAMP ? spread(RAMPS[ramp].stops) : stops.length ? stops : spread(RAMPS.gray.stops);
  return reversed ? chosen.map(([place, color]) => [1 - place, color]).reverse() : chosen;
}

/** 凡例用：CSS の background。direction：値の大きくなる向き（'to top' か 'to right'） */
const gradient = (stops, direction) => `linear-gradient(${direction}, ${stops.map(([place, color]) => `${color} ${+(place * 100).toFixed(2)}%`).join(', ')})`;
export const rampBackground = (style, direction) => gradient(stopsOf(style), direction);
/** 森の色の凡例：左半分が天然林、右半分が人工林。上ほど高い木 */
export const FOREST_BACKGROUND = `${gradient(spread(FOREST.natural), 'to top')} left / 50% 100% no-repeat, ${gradient(spread(FOREST.planted), 'to top')} right / 50% 100% no-repeat`;

/** 描画用：色の並びごとに1行・RAMP_STEPS 段階の、色の表（RGBA）。soften：色の折れ目をなめらかにする段数 */
function pixelsOf(rows, soften = SOFTEN) {
  const pixels = new Uint8Array(RAMP_STEPS * rows.length * 4).fill(255), last = RAMP_STEPS - 1;
  rows.forEach((stops, row) => {
    const colors = Array.from({ length: RAMP_STEPS }, (_, i) => colorAt(stops, i / last));
    for (let i = 0; i <= last; i++) {
      const reach = Math.min(soften, i, last - i);   // 両端の色は変えない
      for (let c = 0; c < 3; c++) {
        let total = 0;
        for (let d = -reach; d <= reach; d++) total += colors[i + d][c];
        pixels[(row * RAMP_STEPS + i) * 4 + c] = Math.round(total / (reach * 2 + 1));
      }
    }
  });
  return pixels;
}
/** 自分で持つ色の並びは、元のとおりに見えるよう、なめらかにしない */
export const rampPixels = (style) => pixelsOf([stopsOf(style)], style.ramp === OWN_RAMP ? 0 : SOFTEN);
/** 1行目が天然林、2行目が人工林 */
export const forestPixels = () => pixelsOf([spread(FOREST.natural), spread(FOREST.planted)]);

// ---- 階級区分 ----

/** 階級の色のもと（プリセットか、カラーランプの名前）か */
export const isPalette = (name) => Object.hasOwn(PRESETS, name) || Object.hasOwn(RAMPS, name);
/** ファイルに記録されていた階級が、正しい形か */
export const isClasses = ({ limits, colors, labels = [] } = {}) => Array.isArray(limits) && Array.isArray(colors) && colors.length === limits.length + 1
  && colors.length >= FEWEST_CLASSES && colors.length <= MOST_CLASSES && limits.every(Number.isFinite) && colors.every(isHexColor)
  && Array.isArray(labels) && labels.every((label) => typeof label === 'string');

/** palette から、count 個の階級の色を等しい間隔で選ぶ */
function classColors(palette, count, reversed) {
  const source = PRESETS[palette]?.colors ?? RAMPS[palette].stops;
  const colors = Array.from({ length: count }, (_, k) => {
    const position = k / (count - 1) * (source.length - 1), at = Math.min(source.length - 2, Math.floor(position));
    return hexOf(mix(source[at], source[at + 1], position - at));
  });
  return reversed ? colors.reverse() : colors;
}

/** 値の幅 width に見合った、小数のけた数 */
const digitsFor = (width) => Math.max(0, Math.min(10, 2 - Math.floor(Math.log10(width || 1))));

/** min〜max を count 個に等しく分けた階級。境界は、幅に見合ったけた数に丸める */
export function equalClasses({ min, max, palette, reversed }, count) {
  const width = (max - min) / count, digits = digitsFor(width);
  return { limits: Array.from({ length: count - 1 }, (_, k) => +(min + width * (k + 1)).toFixed(digits)), colors: classColors(palette, count, reversed) };
}

/** どの階級にも、同じくらいの数の値が入るように、count 個に分けた階級。sorted：小さい順に並べた値 */
export function evenClasses(sorted, { palette, reversed }, count) {
  const digits = digitsFor((sorted.at(-1) - sorted[0]) / count);
  return { limits: Array.from({ length: count - 1 }, (_, k) => +sorted[Math.max(0, Math.ceil(sorted.length * (k + 1) / count) - 1)].toFixed(digits)), colors: classColors(palette, count, reversed) };
}

/** palette を選んだときの階級：プリセットなら境界の値と色の両方、カラーランプなら色だけを替える */
export function paletteClasses(palette, { limits } = {}, reversed = false) {
  const chosen = PRESETS[palette]?.limits ?? limits;
  return { limits: chosen, colors: classColors(palette, chosen.length + 1, reversed) };
}

/** いまの階級が、palette を選んだときのままか（値や色を変えていないか） */
export const isAsChosen = ({ palette, classes, reversed }) => JSON.stringify(paletteClasses(palette, classes, reversed)) === JSON.stringify(classes);

/** 境界の値を1つ変えた階級。名前に数字が入っていれば、値と合わなくなるので、その名前はやめる */
export const withLimit = ({ limits, colors, labels }, at, value) => ({ limits: limits.with(at, value), colors, ...(labels && { labels: labels.map((label) => (/\p{N}/u.test(label) ? '' : label)) }) });

/** 値の小数点より下のけた数（5 なら 0、0.25 なら 2） */
export function decimalsIn(value) {
  const [, digits = '', power = 0] = String(value).match(/(?:\.(\d+))?(?:e([+-]\d+))?$/);
  return Math.max(0, digits.length - power);
}

/** 凡例や階級の一覧に出す小数のけた数。決めていなければ（decimals が負）、階級区分では境界の値をそのまま出せるけた数、連続では1けた */
export const decimalsOf = ({ decimals, classed, classes }) => (decimals >= 0 ? decimals : classed ? Math.max(...classes.limits.map(decimalsIn)) : 1);
/** 階級の境界の値の文字（けた数を決めていなければ、値のまま） */
export const limitText = ({ decimals }, limit) => (decimals >= 0 ? fixed(limit, decimals) : String(limit));

/** 階級ごとの、名前か値の範囲の文字：「<= 5 m」「5 - 10 m」「> 30 m」（単位の前の空きは unitAfter） */
export function classLabels({ classes, decimals, unit }) {
  const texts = classes.limits.map((limit) => limitText({ decimals }, limit)), after = unitAfter(unit);
  const ranges = [...texts.map((text, k) => (k ? `${texts[k - 1]} - ${text}${after}` : `<= ${text}${after}`)), `> ${texts.at(-1)}${after}`];
  return ranges.map((range, k) => classes.labels?.[k] || range);
}

/** 描画用：境界の値と、色（赤・緑・青が 0〜1）の表。足りない分は 0 で埋める */
export function classTables({ limits, colors }) {
  const limitTable = new Float32Array(MOST_CLASSES - 1), colorTable = new Float32Array(MOST_CLASSES * 3);
  limitTable.set(limits);
  colorTable.set(colors.flatMap(unitRgb));
  return { limits: limitTable, colors: colorTable };
}
