/** 点・線・面の塗り分け：「カテゴリ色」＝属性の値ごと（QGIS の「カテゴリ値による定義」）と、「段階」＝数値の大きさごと（QGIS の「連続値による定義」）に、地物を分けて、色を割り当てる */
import { byName } from '../core/format.js';
import { classLabels, isHexColor } from '../map/color-ramps.js';

export const MOST_CATEGORIES = 100;                    // これより種類が多いときは、数の少ないものから「そのほか」にまとめる
export const OTHER_COLOR = '#9aa09c';
const COLORS = ['#1f78b4', '#e6820e', '#2f9e4f', '#d7301f', '#8453b0', '#d3ae00', '#12a5b0', '#d9489a', '#7a5a34', '#8db92e', '#4653c4', '#f08a80'];
const GOLDEN = 137.508;                                // 色相をこの角度ずつずらすと、いくつ作っても、近い色が続かない
const FEW = 30;                                        // 分けるのに向くフィールドとみなす、値の種類の上限
/** 値の順（空欄は最後、「そのほか」はその後ろ） */
const byValue = ({ value: a }, { value: b }) => (a === null) - (b === null) || !a - !b || byName(a, b);

/** 値の順に並べ替えたもの（色の一覧にも、分けた地物の組にも使える） */
export const inNaturalOrder = (items) => items.toSorted(byValue);

/** k 番目に割り当てる色 */
function colorAt(k) {
  if (k < COLORS.length) return COLORS[k];
  const hue = k * GOLDEN % 360, light = [0.42, 0.62, 0.52][k % 3], reach = 0.6 * Math.min(light, 1 - light);
  const part = (n) => { const t = (n + hue / 30) % 12; return light - reach * Math.max(-1, Math.min(t - 3, 9 - t, 1)); };
  return `#${[0, 8, 4].map((n) => Math.round(part(n) * 255).toString(16).padStart(2, '0')).join('')}`;
}

/** 属性の値 → 分けるのに使う文字（空欄は ''） */
const keyOf = (value) => String(value ?? '');

/** features を column 番目のフィールドの値で分ける → [{ value, features }]（値の順）。「そのほか」は value が null */
export function splitByValue(features, column) {
  const found = new Map();
  for (const feature of features) {
    const value = keyOf(feature.values[column]);
    if (found.has(value)) found.get(value).push(feature); else found.set(value, [feature]);
  }
  const groups = inNaturalOrder([...found].map(([value, list]) => ({ value, features: list })));
  if (groups.length <= MOST_CATEGORIES) return groups;
  const main = new Set(groups.toSorted((a, b) => b.features.length - a.features.length).slice(0, MOST_CATEGORIES));
  return [...groups.filter((group) => main.has(group)), { value: null, features: groups.filter((group) => !main.has(group)).flatMap((group) => group.features) }];
}

/** 属性の値 → 数（数でなければ NaN） */
const numberIn = (value) => (value === null || value === undefined || value === '' ? NaN : Number(value));
/** column 番目のフィールドの、数の値（小さい順） */
export const numbersIn = (features, column) => Float64Array.from(features, ({ values }) => numberIn(values[column])).filter(Number.isFinite).sort();

/** features を column 番目のフィールドの大きさで、階級 classes（color-ramps.js）に分ける → 階級ごとの [{ value：階級の番号の文字, features }]。数の入っていないものは、最後に value が null */
export function splitByClass(features, column, { limits }) {
  const groups = Array.from({ length: limits.length + 1 }, (_, k) => ({ value: String(k), features: [] })), rest = { value: null, features: [] };
  for (const feature of features) {
    const number = numberIn(feature.values[column]);
    if (!Number.isFinite(number)) { rest.features.push(feature); continue; }
    const k = limits.findIndex((limit) => number <= limit);
    groups.at(k).features.push(feature);                     // どの境界より大きければ（-1）、最後の階級
  }
  return rest.features.length ? [...groups, rest] : groups;
}

/** 分けた階級に、色・名前・線の太さを付ける。太さは、いちばん下の階級の width から、いちばん上の topWidth まで、同じ幅ずつ変わる（topWidth が 0 なら、どれも width） */
export function dressClasses(groups, { classes, unit, decimals, width, topWidth }) {
  const names = classLabels({ classes, unit, decimals }), last = classes.limits.length;
  return groups.map((group, k) => (group.value === null ? { ...group, color: OTHER_COLOR, width } : { ...group, color: classes.colors[k], label: names[k], width: topWidth ? width + (topWidth - width) * k / last : width }));
}

/** 色の一覧 known（[{ value, color }]。この並びが、凡例の並び）に、まだ色のない値を加えたもの。並べ替えてあれば最後に、値の順のままなら値の順の所に加える */
export function withColors(known, values) {
  const has = new Set(known.map(({ value }) => value)), fresh = values.filter((value) => value !== null && !has.has(value));
  if (!fresh.length) return known;
  const all = [...known, ...fresh.map((value, i) => ({ value, color: colorAt(known.length + i) }))], isNatural = inNaturalOrder(known).every((item, k) => item === known[k]);
  return isNatural ? inNaturalOrder(all) : all;
}

/** 属性の文字が変わったときに、色の一覧の値を、新しいものに合わせる。pairs：[[前の値, 新しい値]…] */
export function renameValues(categories, pairs) {
  const now = new Map(pairs.map((pair) => pair.map(keyOf))), moved = categories.map((item) => ({ ...item, value: now.get(item.value) ?? item.value }));
  return [...new Map(moved.map((item) => [item.value, item])).values()];
}

/** 初めに選んでおくフィールド：値が何種類かに分かれる、最初のもの（なければ1つ目） */
export function suggestField({ fields, features }) {
  const isFit = (_, column) => { const kinds = new Set(features.map(({ values }) => keyOf(values[column]))).size; return kinds > 1 && kinds <= FEW && kinds < features.length; };
  return (fields.find(isFit) ?? fields[0])?.name ?? '';
}

/** 画面に出す名前 */
export const categoryLabel = ({ value, label }) => label || (value === null ? 'そのほか' : value || '（空欄）');

/** ファイルに記録されていた色の一覧が、正しい形か */
export const isCategories = (list) => Array.isArray(list) && list.every((item) => typeof item?.value === 'string' && isHexColor(item.color) && ['string', 'undefined'].includes(typeof item.label));
