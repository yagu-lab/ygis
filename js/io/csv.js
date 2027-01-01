/**
 * CSV・TSV（区切り文字で区切った、文字だけの表）を、点の地物として読む。
 *  読み方の設定 table = { encoding（文字コード）, delimiter（区切り文字）, header（1行目がフィールド名か）, x, y, z（座標に使うフィールドの名前。z は、使わないなら空） }。
 *  はじめの設定は、ファイルの先頭の部分から見当をつける（guessTable・guessColumns）。.ygis には、使った設定を記録して、次からは何も尋ねずに読む。
 */
import { getCrs, zoneExtent } from '../core/crs.js';
import { num } from '../core/format.js';
import { inBox } from '../core/geometry.js';
import { Problem } from '../core/problem.js';
import { breather } from '../core/turns.js';
import { Column, uniqueNames } from './columns.js';
import { isUtf8 } from './text.js';

export const ENCODINGS = { 'utf-8': 'UTF-8', shift_jis: 'Shift_JIS', 'utf-16': 'UTF-16' };
export const DELIMITERS = { ',': 'カンマ', '\t': 'タブ', ';': 'セミコロン' };

const HEAD_BYTES = 262144;             // 見当をつけるときに読む、先頭の部分の長さ
const HEAD_ROWS = 50;                  // 見当をつけるときに見る行の数
const MOST_COLUMNS = 1000;
const LONGEST_CELL = 100000;           // 引用符で囲んだ値の長さの上限（閉じる引用符のない所で、残りをすべて1つの値にしてしまわないように）
const FARTHEST = 1e7;                  // 平面直角座標として扱う値の上限 m
const JAPAN = [120, 20, 155, 50];      // 日本のあたりの緯度・経度
const NEAR = 20000;                    // いまの地図の範囲からこれ以内なら、地図と同じ場所のデータとみなす m
const SHOWN_ROWS = 10;                 // 読まなかった行の番号を、お知らせに並べる数
const [LF, CR, SPACE, QUOTE] = ['\n', '\r', ' ', '"'].map((char) => char.charCodeAt(0));

// ---- 文字と行 ----

const isUtf16 = ([a, b]) => (a === 0xff && b === 0xfe) || (a === 0xfe && b === 0xff);

function decode(bytes, encoding) {
  return new TextDecoder(encoding === 'utf-16' && bytes[0] === 0xfe ? 'utf-16be' : encoding).decode(bytes, { stream: true });     // stream：先頭の部分だけを読むとき、途切れた文字を「�」にしない
}

/** 引用符で囲んだ値 → { cell, stop（そのすぐ後ろの位置） }。囲みになっていなければ null（引用符も、ただの文字として読む） */
function quotedCell(text, at, mark) {
  const skipSpaces = (from) => { let i = from; while (text.charCodeAt(i) === SPACE) i++; return i; };
  const start = skipSpaces(at);
  if (text.charCodeAt(start) !== QUOTE) return null;
  for (let i = text.indexOf('"', start + 1); i >= 0 && i - start < LONGEST_CELL; i = text.indexOf('"', i + 2)) {
    if (text.charCodeAt(i + 1) === QUOTE) continue;                // 2つ続きの引用符は、値の中の引用符
    const stop = skipSpaces(i + 1);
    if (stop < text.length && ![mark, LF, CR].includes(text.charCodeAt(stop))) return null;
    return { cell: text.slice(start + 1, i).replaceAll('""', '"').replace(/\r\n?/g, '\n'), stop };
  }
  return null;
}

/** 1行ずつ取り出す → { cells：値の並び, row：行の番号（表計算ソフトで開いたときと同じ） }。空の行は飛ばす */
function* rowsOf(text, delimiter) {
  const mark = delimiter.charCodeAt(0), end = text.length;
  for (let at = 0, row = 1; at < end; row++) {
    const cells = [];
    let code = mark, isBlank = true;
    while (code === mark) {
      const quoted = quotedCell(text, at, mark);
      let stop = quoted?.stop ?? at;
      if (!quoted) for (let c = text.charCodeAt(stop); stop < end && c !== mark && c !== LF && c !== CR;) c = text.charCodeAt(++stop);
      const cell = quoted?.cell ?? text.slice(at, stop).trim();
      cells.push(cell);
      if (cell) isBlank = false;
      if (cells.length > MOST_COLUMNS) throw new Problem(`列が多すぎます（${num(MOST_COLUMNS)} 列まで）。区切り文字を確認してください。`);
      code = stop < end ? text.charCodeAt(stop) : LF;
      at = stop + 1;
    }
    if (code === CR && text.charCodeAt(at) === LF) at++;
    if (!isBlank) yield { cells, row };
  }
}

/** 先頭の部分の行。text が途中で切れているとき（isCut）は、最後の行を除く */
function headRows({ text, isCut }, delimiter) {
  const rows = [];
  for (const line of rowsOf(text, delimiter)) {
    rows.push(line);
    if (rows.length > HEAD_ROWS) return rows;
  }
  return isCut && rows.length > 1 ? rows.slice(0, -1) : rows;
}

// ---- 数値 ----

const NUMBER = /^[+-]?(\d+\.?\d*|\.\d+)(e[+-]?\d+)?$/i;
const GROUPED = /^[+-]?\d{1,3}(,\d{3})+(\.\d+)?$/;
/** 度分秒：35°12′34.5″、35度12分34.5秒、N35.123、北緯35度 など */
const DEGREES = /^([NSEW]|北緯|南緯|東経|西経)?\s*([+-]?)(\d+(?:\.\d+)?)\s*(?:[°º度]\s*(?:(\d+(?:\.\d+)?)\s*[′'’分]\s*(?:(\d+(?:\.\d+)?)\s*(?:″|′′|''|’’|["”秒])\s*)?)?)?([NSEW])?$/i;

/** 座標の値を読む → 数（空欄は null、読めなければ NaN） */
function toCoordinate(given = '') {
  if (NUMBER.test(given)) return Number(given);
  const text = given.normalize('NFKC').replace(/[−‐–]/g, '-').trim();
  if (!text) return null;
  const plain = text.replace(/\s*m$/i, '');
  if (NUMBER.test(plain)) return Number(plain);
  if (GROUPED.test(plain)) return Number(plain.replaceAll(',', ''));
  const found = text.match(DEGREES);
  if (!found) return NaN;
  const [, before, sign, degrees, minutes = 0, seconds = 0, after] = found;
  if (minutes >= 60 || seconds >= 60) return NaN;
  return (sign === '-' || /[SW南西]/i.test(`${before ?? ''}${after ?? ''}`) ? -1 : 1) * (+degrees + minutes / 60 + seconds / 3600);
}

// ---- 見当をつける ----

/** 文字コードと区切り文字、1行目がフィールド名かの見当をつける → table のうちの { encoding, delimiter, header } */
export function guessTable(bytes) {
  const encoding = isUtf16(bytes) ? 'utf-16' : isUtf8(bytes) ? 'utf-8' : 'shift_jis';
  if (encoding !== 'utf-16' && bytes.subarray(0, 4096).includes(0)) throw new Problem('CSV として読み取れません。Excel のファイルは、Excel で「CSV」の形式にして保存し直してください。');
  const head = headText(bytes, encoding), delimiter = guessDelimiter(head), rows = headRows(head, delimiter);
  if (!rows.length) throw new Problem('ファイルの中身がありません。');
  return { encoding, delimiter, header: guessHeader(rows) };
}

const headText = (bytes, encoding) => ({ text: decode(bytes.subarray(0, HEAD_BYTES), encoding), isCut: bytes.length > HEAD_BYTES });

/** 区切り文字：ほとんどの行が、同じ数（2つ以上）に分かれるもの。タブとセミコロンは、値の中にはめったに出てこないので、先に見る */
function guessDelimiter(head) {
  const scores = ['\t', ';', ','].map((delimiter) => {
    const counts = new Map(), rows = headRows(head, delimiter);
    for (const { cells } of rows) if (cells.length > 1) counts.set(cells.length, (counts.get(cells.length) ?? 0) + 1);
    return [delimiter, Math.max(0, ...counts.values()) / Math.max(1, rows.length)];
  });
  return (scores.find(([, share]) => share >= 0.8) ?? scores.toSorted((a, b) => b[1] - a[1]).find(([, share]) => share > 0) ?? [','])[0];
}

const isNumberCell = (cell) => Number.isFinite(toCoordinate(cell));

/** 1行目が、フィールド名か：数の列の1行目が数でなければ、名前。数の列がなければ、名前とみなす */
function guessHeader([first, ...others]) {
  if (!others.length) return !first.cells.some(isNumberCell);
  const numeric = first.cells.map((_, k) => k).filter((k) => others.filter(({ cells }) => isNumberCell(cells[k])).length > others.length / 2);
  return !numeric.length || numeric.some((k) => first.cells[k] && !isNumberCell(first.cells[k]));
}

/** 先頭の部分の、フィールドの名前と行 → { names, rows } */
export function headOf(bytes, { encoding, delimiter, header }) {
  const rows = headRows(headText(bytes, encoding), delimiter), titles = header ? rows.shift()?.cells ?? [] : [];
  const width = Math.max(titles.length, ...rows.map(({ cells }) => cells.length), 0);
  return { names: uniqueNames(Array.from({ length: width }, (_, k) => titles[k] ?? '')), rows };
}

/** 座標のフィールドによくある名前。前の組ほど優先する */
const PAIRS = [
  [/^(gps)?(lon|lng|long)(dd|deg|wgs84|jgd\d*)?$|longitude|経度|東経/, /^(gps)?lat(dd|deg|wgs84|jgd\d*)?$|latitude|緯度|北緯/],
  [/^(e|east)$|easting|東距|東座標|東方向/, /^(n|north)$|northing|北距|北座標|北方向/],
  [/^(point|pos|coord|座標)?x(座標|coord|coordinate|値)?$/, /^(point|pos|coord|座標)?y(座標|coord|coordinate|値)?$/],
];
const [GRID, XY] = [1, 2];
const HEIGHT = /^(point|pos|coord|座標)?z(座標|coord|coordinate|値)?$|^(h|h座標)?標高|^地盤高|楕円体高|^elev|elevation|^alt$|altitude|^ele$/;
/** 名前を比べる形にする（単位などのかっこ書き・空白・記号は除く） */
const wordOf = (name) => (name.normalize('NFKC').toLowerCase().replace(/[\s_.-]/g, '').replace(/[([【].*$/, '') || name);

const middle = (list) => list.toSorted((a, b) => a - b)[Math.floor(list.length / 2)];
/** 見本の行の、k 番目の列の座標（真ん中の値）。半分以上が数でなければ NaN */
function sampleOf(rows, k) {
  const given = rows.map(({ cells }) => toCoordinate(cells[k])).filter((value) => value !== null), values = given.filter(Number.isFinite);
  return values.length && values.length >= given.length / 2 ? middle(values) : NaN;
}

/**
 * 座標のフィールドと座標系の見当をつける → { x, y, z（見つからなければ空）, epsg, isSwapped（「X が北向き」の測量の並びとみて、入れ替えたか） }
 * head：headOf の結果、plane：平面直角座標のときに選ぶ座標系、near：いまの地図の範囲（plane の座標。なければ null）
 */
export function guessColumns({ names, rows }, { plane, near }) {
  const words = names.map(wordOf), samples = names.map((_, k) => sampleOf(rows, k)), isUsable = (k) => Number.isFinite(samples[k]);
  const search = (pattern) => { const found = words.map((_, k) => k).filter((k) => pattern.test(words[k])); return found.find(isUsable) ?? found[0] ?? -1; };
  const pairs = PAIRS.map((patterns) => patterns.map(search)), kind = pairs.findIndex(([a, b]) => a >= 0 && b >= 0 && a !== b);
  const isDegrees = (k, least, most) => samples[k] >= least && samples[k] <= most && rows.some(({ cells }) => /\.\d{3,}\s*$/.test(cells[k] ?? ''));      // 名前から分からないときは、日本の緯度・経度らしい、小数の値（材積や林齢と、間違えないように）
  let [x, y] = pairs[kind] ?? [words.findIndex((_, k) => isDegrees(k, JAPAN[0], JAPAN[2])), words.findIndex((_, k) => isDegrees(k, JAPAN[1], JAPAN[3]))];
  if (x < 0 || y < 0) [x, y] = [-1, -1];
  const swap = () => { [x, y] = [y, x]; };

  const isFine = (k) => rows.some(({ cells }) => /\.\d{5,}\s*$/.test(cells[k] ?? '')), isWide = Math.abs(samples[x]) > 180 || Math.abs(samples[y]) > 180;
  const isLonLat = x >= 0 && kind !== GRID && !isWide && (kind !== XY || [[x, y], [y, x]].some(([a, b]) => inBox([samples[a], samples[b]], JAPAN)) || (isFine(x) && isFine(y)));
  let isSwapped = false;
  if (isLonLat && inBox([samples[y], samples[x]], JAPAN)) swap();
  else if (x >= 0 && !isLonLat && kind !== GRID && isNorthFirst([samples[x], samples[y]], plane, near)) {
    swap();
    isSwapped = true;
  }
  const z = words.findIndex((word, k) => k !== x && k !== y && HEIGHT.test(word) && isUsable(k));
  return { x: names[x] ?? '', y: names[y] ?? '', z: names[z] ?? '', epsg: isLonLat || x < 0 ? 4326 : plane, isSwapped };
}

/** 座標らしいフィールドのない、ただの表なら、その読み方の設定（座標があれば null）。hints：guessColumns の plane と near */
export function plainReading(bytes, hints) {
  const guess = guessTable(bytes);
  return guessColumns(headOf(bytes, guess), hints).x ? null : { ...guess, x: '', y: '', z: '' };
}

/** 平面直角座標の X・Y が、測量の並び（X が北向き）か。地図の範囲か、系の範囲に、入れ替えたときだけ収まるなら、そうとみなす */
function isNorthFirst([x, y], plane, near) {
  for (const [box, reach] of [[near, NEAR], [zoneExtent(plane), 0]]) {
    if (!box) continue;
    const [asIs, swapped] = [inBox([x, y], box, reach), inBox([y, x], box, reach)];
    if (asIs !== swapped) return swapped;
  }
  return false;
}

/** 選んだフィールドと座標系で読めそうかを、見本の行で確かめる → 画面に出す注意（なければ空） */
export function doubtOf({ names, rows }, { x, y, epsg }) {
  const [a, b] = [x, y].map((name) => sampleOf(rows, names.indexOf(name))), isGeographic = getCrs(epsg).kind === 'geographic';
  if (!Number.isFinite(a) || !Number.isFinite(b)) return '選んだフィールドに、座標の数値がありません。';
  if (isGeographic && (Math.abs(a) > 180 || Math.abs(b) > 180)) return '緯度・経度にしては、値が大きすぎます。座標参照系を確認してください。';
  if (isGeographic && inBox([b, a], JAPAN)) return 'X と Y が逆のようです（X が経度、Y が緯度です）。';
  return !isGeographic && inBox([a, b], JAPAN) ? '緯度・経度の値のようです。座標参照系を確認してください。' : '';
}

// ---- 全体を読む ----

const isTable = ({ encoding, delimiter, header, x, y, z }) => Object.hasOwn(ENCODINGS, encoding) && Object.hasOwn(DELIMITERS, delimiter) && typeof header === 'boolean' && [x, y, z].every((name) => typeof name === 'string') && !x === !y;
/** ファイル（.ygis）に記録されていた読み方の設定（X と Y の両方が空なら、座標のない表）。使えなければ null */
export const usableTable = (saved) => (saved && isTable(saved) ? saved : null);

/** 座標として使えない理由（使えるなら空） */
function faultOf(x, y, isGeographic) {
  if (x === null || y === null) return '座標が空欄';
  if (Number.isNaN(x) || Number.isNaN(y)) return '数値でない';
  if (isGeographic ? Math.abs(x) > 180 || Math.abs(y) > 90 || (!x && !y) : Math.abs(x) > FARTHEST || Math.abs(y) > FARTHEST) return '範囲外';       // 緯度・経度の 0, 0 は、GPS の記録もれ
  return '';
}

/** 読まなかった行の説明。faults = [[行の番号, 理由]…] */
function skipText(faults) {
  const counts = [...new Set(faults.map(([, reason]) => reason))].map((reason) => `${reason} ${num(faults.filter((fault) => fault[1] === reason).length)} 行`);
  const numbers = faults.slice(0, SHOWN_ROWS).map(([row]) => row).join('、');
  return `${num(faults.length)} 行をスキップしました（${counts.join('、')}）：${numbers} 行目${faults.length > SHOWN_ROWS ? ' など' : ''}`;
}

/** 全体を行に分ける → { names：フィールドの名前, titles：1行目にあった名前（なければ空の一覧）, lines：データの行（rowsOf と同じ） } */
async function linesOf(bytes, table, rest) {
  const text = decode(bytes, table.encoding), lines = [];
  let titles = table.header ? null : [], width = 0, done = 0;
  for (const line of rowsOf(text, table.delimiter)) {
    if (titles) lines.push(line); else titles = line.cells;
    width = Math.max(width, line.cells.length);
    if (++done % 500 === 0) await rest('表を読み込んでいます', 0.3);
  }
  if (!lines.length) throw new Problem('データの行がありません。');
  return { names: uniqueNames(Array.from({ length: width }, (_, k) => titles[k] ?? '')), titles, lines };
}

/** 行の文字を、フィールドの型に合わせた値にする → { fields, rows：値の並びの一覧 }。all：行ごとの、文字の並び。from：進み具合の、始まりの割合 */
async function valuesOf(all, { names, titles }, rest, from) {
  const columns = names.map((name) => new Column(name)), rows = [];
  for (const [i, cells] of all.entries()) {
    cells.forEach((cell, k) => columns[k].see(cell));
    if (i % 500 === 0) await rest('属性を読み取っています', from);
  }
  const used = columns.map((_, k) => k).filter((k) => titles[k] || !columns[k].isEmpty);         // 名前も値もない列（表計算ソフトが付ける、余分な区切り）は除く
  for (const [i, cells] of all.entries()) {
    rows.push(used.map((k) => columns[k].valueOf(cells[k])));
    if (i % 500 === 0) await rest('属性を読み取っています', from + (1 - from) * i / all.length);
  }
  return { fields: used.map((k) => columns[k].field), rows };
}

/** 座標のない、ただの表として読む → { fields, rows }。table：読み方の設定（省略すると、見当をつける） */
export async function readTable(bytes, progress, table = guessTable(bytes)) {
  const rest = breather(progress), whole = await linesOf(bytes, table, rest);
  return valuesOf(whole.lines.map(({ cells }) => cells), whole, rest, 0.4);
}

/** 点のデータとして、全体を読む → { fields, features, note（読まなかった行の説明。なければ空） }。epsg：座標系、progress：進み具合（core/turns.js） */
export async function readCsv(bytes, table, epsg, progress) {
  const rest = breather(progress), isGeographic = getCrs(epsg).kind === 'geographic', whole = await linesOf(bytes, table, rest), { names, lines } = whole, [xAt, yAt] = [table.x, table.y].map((name) => names.indexOf(name));
  const lacking = [table.x, table.y].find((name) => !names.includes(name));
  if (lacking) throw new Problem(`フィールド「${lacking}」がありません。`);

  const shapes = [], kept = [], faults = [];
  for (const [i, { cells, row }] of lines.entries()) {
    const x = toCoordinate(cells[xAt]), y = toCoordinate(cells[yAt]), fault = faultOf(x, y, isGeographic);
    if (fault) faults.push([row, fault]);
    else {
      shapes.push([[x, y]]);
      kept.push(cells);
    }
    if (i % 500 === 0) await rest('座標を読み取っています', 0.4 + 0.3 * i / lines.length);
  }
  if (!kept.length) throw new Problem(`座標を読み取れる行がありません（${faults[0][1]}：${num(faults.length)} 行）。X・Y のフィールドと、座標参照系を確認してください。`);

  const { fields, rows } = await valuesOf(kept, whole, rest, 0.7);
  return { fields, features: rows.map((values, i) => ({ shape: shapes[i], values })), note: faults.length ? skipText(faults) : '' };
}
