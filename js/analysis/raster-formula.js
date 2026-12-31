/**
 * ラスタ演算の式を、セルの値の並びに対して計算する（raster-maker.js の中で使う。式の読み方は、フィールド計算と同じ expression.js）。
 *  たくさんのセルを速く計算するため、節ごとに、まとめて並びを作っていく。「データなし」は NaN で表し、どれかが「データなし」なら、答えも「データなし」になる。
 *  比べる計算と and・or・not の答えは、成り立てば 1、成り立たなければ 0。
 */
import { Problem } from '../core/problem.js';
import { findName, parse } from './expression.js';

/** 計算できない答え（0で割ったときの無限大など）を、「データなし」にする */
const sure = (value) => (Number.isFinite(value) ? value : NaN);
/** 比べた答え。どちらかが「データなし」なら、「データなし」 */
const test = (compare) => (a, b) => (a !== a || b !== b ? NaN : compare(a, b) ? 1 : 0);

const PAIRS = {
  '+': (a, b) => a + b, '-': (a, b) => a - b, '*': (a, b) => a * b, '/': (a, b) => sure(a / b), '%': (a, b) => a % b, '^': (a, b) => sure(a ** b),
  '=': test((a, b) => a === b), '<>': test((a, b) => a !== b), '!=': test((a, b) => a !== b), '<=': test((a, b) => a <= b), '>=': test((a, b) => a >= b), '<': test((a, b) => a < b), '>': test((a, b) => a > b),
  and: test((a, b) => a && b), or: test((a, b) => a || b),
};
const SINGLES = {
  minus: (x) => -x, not: (x) => (x !== x ? NaN : x ? 0 : 1),
  floor: Math.floor, ceil: Math.ceil, abs: Math.abs, sqrt: Math.sqrt, sin: Math.sin, cos: Math.cos, tan: (x) => sure(Math.tan(x)), radians: (x) => x * Math.PI / 180, degrees: (x) => x * 180 / Math.PI, to_int: Math.round, to_real: (x) => x,
};

const eachOne = (fn) => (a) => { const out = new Float64Array(a.length); for (let k = 0; k < out.length; k++) out[k] = fn(a[k]); return out; };
const eachPair = (fn) => (a, b) => { const out = new Float64Array(a.length); for (let k = 0; k < out.length; k++) out[k] = fn(a[k], b[k]); return out; };
const rounded = (x, digits) => { const power = 10 ** digits; return Math.sign(x) * Math.round(Math.abs(x) * power * (1 + Number.EPSILON)) / power; };

/** 関数の名前 → (値の並びの一覧) → 答えの並び */
const FUNCTIONS = {
  ...Object.fromEntries(Object.entries(SINGLES).map(([name, fn]) => [name, ([a]) => eachOne(fn)(a)])),
  round: ([a, digits]) => (digits ? eachPair(rounded)(a, digits) : eachOne((x) => rounded(x, 0))(a)),
  max: (list) => list.reduce(eachPair(Math.max)),
  min: (list) => list.reduce(eachPair(Math.min)),
  if: ([when, yes, no]) => { const out = new Float64Array(when.length); for (let k = 0; k < out.length; k++) out[k] = when[k] !== when[k] ? NaN : when[k] ? yes[k] : no[k]; return out; },
};

/**
 * 式を読む → { used（式に出てくるラスタの番号。names の中の）, run(ラスタの番号 → 値の並び（Float64Array。「データなし」は NaN）, セルの数) → 答えの並び }。計算できない式では、理由を書いたエラーになる
 * names：使えるラスタの名前
 */
export function compileCells(source, names) {
  const used = new Set();
  const raster = (name, hint = '「ファイル…」で加えるか、名前のボタンから選んでください。') => {
    const at = findName(name, names);
    if (at < 0) throw new Problem(`「${name}」というラスタはありません。${hint}`);
    used.add(at);
    return (tables) => tables.get(at);
  };
  const same = (value) => (_, count) => new Float64Array(count).fill(value);
  const call = (name, parts) => {
    const run = FUNCTIONS[name], inside = parts.map(made);
    if (!run) throw new Problem(`「${name}」は、ラスタ演算では使えません。`);
    return (tables, count) => run(inside.map((part) => part(tables, count)));
  };
  const pair = (sign, left, right) => {
    const [a, b] = [made(left), made(right)], fn = PAIRS[sign];
    if (!fn) throw new Problem(`「${sign}」は、ラスタ演算では使えません。`);
    return (tables, count) => eachPair(fn)(a(tables, count), b(tables, count));
  };
  const build = {
    number: ({ value }) => same(value),
    text: ({ value }) => { throw new Problem(`文字（'${value}'）は、ラスタ演算では使えません。ラスタの名前は " " で囲みます。`); },
    measure: ({ value }) => { throw new Problem(`「$${value}」は、ラスタ演算では使えません。`); },
    field: ({ value }) => raster(value),
    word: ({ value }) => (findName(value, names) < 0 && /^(null|true|false)$/i.test(value) ? same({ null: NaN, true: 1, false: 0 }[value.toLowerCase()]) : raster(value, '記号や空白の入った名前は " " で囲んでください。')),
    call: ({ name, parts }) => call(name, parts),
    minus: ({ part }) => call('minus', [part]),
    not: ({ part }) => call('not', [part]),
    power: ({ left, right }) => pair('^', left, right),
    pair: ({ sign, left, right }) => pair(sign, left, right),
  };
  const made = (node) => build[node.type](node), run = made(parse(source));
  if (!used.size) throw new Problem('式に、ラスタを1つ以上入れてください。');
  return { used: [...used], run };
}
