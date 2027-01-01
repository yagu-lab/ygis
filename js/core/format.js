/** 数値の表記をそろえるための小さな関数 */

const cache = new Map();

/** 3桁区切り・小数 digits 桁の数字（丸めて 0 になる負の数は、「-0」にしない） */
export function num(value, digits = 0) {
  if (!cache.has(digits)) {
    cache.set(digits, new Intl.NumberFormat('ja-JP', { minimumFractionDigits: digits, maximumFractionDigits: digits, signDisplay: 'negative' }));
  }
  return cache.get(digits).format(value);
}

/** 余分な 0 を付けない数字（0.5、1、2.5 など） */
export const short = (value) => String(+value.toFixed(3));

/** 小数 digits 桁ちょうどの数字（区切りなし。丸めて 0 になる負の数は、「-0」にしない） */
export const fixed = (value, digits) => (+value.toFixed(digits) || 0).toFixed(digits);

/** 数字のうしろに付ける単位（° や % は、数字との間を空けない） */
export const unitAfter = (unit) => (unit && !/^[°%％]/.test(unit) ? ` ${unit}` : unit);

/** 数の、小数点より下のけた数 */
export const placesOf = (value) => String(value).split('.')[1]?.length ?? 0;

/** 名前の順に並べるための比べ方（「2班」は「10班」より前） */
export const byName = new Intl.Collator('ja', { numeric: true }).compare;

/** 縮尺の欄に入れた文字（「1:2500」「2,500」「２５００」のどれでもよい）→ 分母の数。読めなければ NaN か 0 */
export const scaleFrom = (text) => Number(text.normalize('NFKC').replace(/^\s*1\s*[:/]/, '').replace(/[,\s]/g, ''));

/** ファイルの大きさ */
export function bytes(size) {
  return size >= 1048576 ? `${num(size / 1048576, 1)} MB` : `${num(Math.max(1, size / 1024))} KB`;
}

export const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
/** min〜max の間の数かを調べる関数 */
export const within = (min, max) => (value) => value >= min && value <= max;
