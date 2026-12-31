/**
 * フィールド計算と属性検索の式（QGIS の式のうち、よく使うものだけに絞った小さな計算）。
 *  数、'文字'、フィールドの名前（そのまま書くか、"名前"）、＋ − × ÷ ^ ||（文字をつなぐ）、比べる記号、LIKE・ILIKE（% は何文字でも、_ は1文字）、IN (…)、IS NULL、and・or・not、関数、$ で始まる計測値が使える。
 *  全角で書いてもよい。空欄や、答えの出ない計算（0で割るなど）を含むところは、空欄になる。
 */
import { Problem } from '../core/problem.js';

const by = (read) => (m) => read(m) ?? null;

/**
 * $ で始まる計測値 [名前, 説明, 値の取り出し方, ほかの呼び方（QGIS と同じ英語の名前など）…]。長さは m、面積は ㎡、勾配と傾斜は度。並びは「水平」が先、「斜」が後。
 * 水平の値は、どれも平面直角座標の上の平面の幾何で計算する（QGIS の area($geometry) などと同じ。楕円体の計算はしない）
 */
export const MEASURES = {
  line: [
    ['水平距離', '水平延長。平面直角座標での長さ m', by((m) => m.horizontal), 'length', '水平延長'], ['斜距離', '地形（DEM）に沿った長さ m', by((m) => m.slope), 'slope_length'],
    ['高低差', '終点の標高 − 始点の標高 m', by((m) => m.rise)], ['始点標高', 'm', by((m) => m.start)], ['終点標高', 'm', by((m) => m.end)],
    ['平均勾配', '度', by((m) => m.average?.degree)], ['最大勾配', '度', by((m) => m.steepest?.degree)],
  ],
  polygon: [
    ['水平面積', '平面直角座標での面積 ㎡', by((m) => m.horizontal), 'area'], ['斜面積', '地形（DEM）に沿った面積 ㎡', by((m) => m.slope), 'slope_area'],
    ['水平周囲長', '平面直角座標での周囲の長さ m', by((m) => m.perimeter.horizontal), 'perimeter', '周囲長'], ['斜周囲長', '地形（DEM）に沿った周囲の長さ m', by((m) => m.perimeter.slope)], ['平均傾斜', '度', by((m) => m.average)],
  ],
  point: [['標高', 'm', by((m) => m.elevation), 'z'], ['傾斜', '度', by((m) => m.slope)]],
};

const number = (value) => { const n = typeof value === 'string' ? Number(value.trim() || NaN) : typeof value === 'number' ? value : NaN; return Number.isFinite(n) ? n : null; };
/** 値を文字にする（小数の計算の端数は、丸める） */
export const text = (value) => (typeof value === 'number' ? String(Number.isInteger(value) ? value : +value.toPrecision(12)) : typeof value === 'boolean' ? (value ? 'はい' : 'いいえ') : String(value));
const isBlank = (value) => value === null || value === undefined, isNo = (value) => !value && !isBlank(value);
/** すべてが数のときだけ計算する */
const numeric = (fn) => (...values) => { const list = values.map(number); return list.some((n) => n === null) ? null : number(fn(...list)); };
const filled = (fn) => (...values) => (values.some(isBlank) ? null : fn(...values));

/** 関数 [引数の数の下限, 上限, 計算]。値はすべて計算してから渡される */
const FUNCTIONS = {
  round: [1, 2, numeric((x, digits = 0) => Math.sign(x) * Math.round(Math.abs(x) * 10 ** digits * (1 + Number.EPSILON)) / 10 ** digits)],
  floor: [1, 1, numeric(Math.floor)], ceil: [1, 1, numeric(Math.ceil)], abs: [1, 1, numeric(Math.abs)], sqrt: [1, 1, numeric(Math.sqrt)],
  sin: [1, 1, numeric(Math.sin)], cos: [1, 1, numeric(Math.cos)], tan: [1, 1, numeric(Math.tan)], radians: [1, 1, numeric((x) => x * Math.PI / 180)], degrees: [1, 1, numeric((x) => x * 180 / Math.PI)],
  max: [1, 99, numeric(Math.max)], min: [1, 99, numeric(Math.min)],
  coalesce: [1, 99, (...values) => values.find((value) => !isBlank(value)) ?? null],
  if: [3, 3, (test, yes, no) => (test ? yes : no)],
  length: [1, 1, filled((value) => [...text(value)].length)], upper: [1, 1, filled((value) => text(value).toUpperCase())], lower: [1, 1, filled((value) => text(value).toLowerCase())],
  left: [2, 2, filled((value, count) => [...text(value)].slice(0, count).join(''))], right: [2, 2, filled((value, count) => (count > 0 ? [...text(value)].slice(-count).join('') : ''))],
  replace: [3, 3, filled((value, from, to) => text(value).replaceAll(text(from), text(to)))],
  to_string: [1, 1, filled(text)], to_int: [1, 1, numeric(Math.round)], to_real: [1, 1, numeric((x) => x)],
};

/** 2つの値を比べる。数として読めるものどうしは、数で比べる（どちらも文字のときは、'1' と '01' を区別できるように、文字のまま比べる。QGIS と同じ） */
const compare = (test) => filled((a, b) => { const [x, y] = typeof a === 'string' && typeof b === 'string' ? [null, null] : [number(a), number(b)]; return x !== null && y !== null ? test(x - y) : test(text(a) < text(b) ? -1 : text(a) > text(b) ? 1 : 0); });
/** 2つの値の計算。弱い順（先に書いた段ほど、あとで計算する） */
const LEVELS = [
  { or: (a, b) => (a || b ? true : isBlank(a) || isBlank(b) ? null : false) }, { and: (a, b) => (isNo(a) || isNo(b) ? false : isBlank(a) || isBlank(b) ? null : true) },
  { '=': compare((d) => d === 0), '<>': compare((d) => d !== 0), '!=': compare((d) => d !== 0), '<=': compare((d) => d <= 0), '>=': compare((d) => d >= 0), '<': compare((d) => d < 0), '>': compare((d) => d > 0) },
  { '||': filled((a, b) => text(a) + text(b)) }, { '+': numeric((a, b) => a + b), '-': numeric((a, b) => a - b) },
  { '*': numeric((a, b) => a * b), '/': numeric((a, b) => a / b), '%': numeric((a, b) => a % b) },
];
const power = numeric((a, b) => a ** b);
const COMPARISONS = 2, same = LEVELS[COMPARISONS]['='];
const WILD = { '%': '.*', _: '.' };
/** 文字が、型（% は何文字でも、_ は1文字。\% と \_ は、その文字そのもの）に合うか */
const like = (flags) => {
  let known = null, form = null;       // 同じ型がくり返し来るので、直前のものを使い回す
  return filled((value, pattern) => {
    if (pattern !== known) form = new RegExp(`^${text(known = pattern).replace(/\\[%_\\]|[\s\S]/gu, (part) => WILD[part] ?? part.replace(/^\\(?=.)/, '').replace(/[\\^$.*+?()[\]{}|]/, '\\$&'))}$`, flags);
    return form.test(text(value));
  });
};
/** 言葉で書く調べ方。式の木では、関数（'call'）と同じ形になる */
const TESTS = {
  like: like('su'), ilike: like('sui'), 'is null': isBlank,
  in: (value, ...list) => { const answers = list.map((each) => same(value, each)); return answers.includes(true) ? true : answers.includes(null) ? null : false; },
};
const WORDS = { null: null, true: true, false: false };

const TOKEN = /\s*(?:(\d+\.?\d*(?:e[+-]?\d+)?|\.\d+)|'((?:[^']|'')*)'|"((?:[^"]|"")*)"|\$([\p{L}_][\p{L}\p{N}_]*)|([\p{L}_][\p{L}\p{N}_]*)|(\|\||<>|!=|<=|>=|[-+*/%^=<>(),]))/uy;
/** 引用符の外の、全角の記号・数字を半角にする */
const plain = (source) => source.replace(/[“”＂]/g, '"').replace(/[‘’＇]/g, "'")
  .replace(/'(?:[^']|'')*'|"(?:[^"]|"")*"|[^'"]+/g, (part) => (/^['"]/.test(part) ? part : part.normalize('NFKC').replace(/×/g, '*').replace(/÷/g, '/').replace(/[−–]/g, '-').replace(/、/g, ',')));
const key = (name) => name.normalize('NFKC').toUpperCase();

function split(source) {
  const tokens = [];
  TOKEN.lastIndex = 0;
  while (source.slice(TOKEN.lastIndex).trim()) {
    const at = TOKEN.lastIndex, found = TOKEN.exec(source);
    if (!found) throw new Problem(`「${source.slice(at).trim().slice(0, 12)}」の所が読めません。文字は ' ' で、記号の入ったフィールドの名前は " " で囲んでください。`);
    const [, digits, quoted, field, measure, word, sign] = found;
    tokens.push(digits !== undefined ? { type: 'number', value: Number(digits) } : quoted !== undefined ? { type: 'text', value: quoted.replaceAll("''", "'") }
      : field !== undefined ? { type: 'field', value: field.replaceAll('""', '"') } : measure !== undefined ? { type: 'measure', value: measure } : word !== undefined ? { type: 'word', value: word } : { type: 'sign', value: sign });
  }
  return tokens;
}

/**
 * 式を読む → 式の木。読めない式では、理由を書いたエラーになる。
 *  節 = { type: 'number'・'text'（値 value）、'field'（" " で囲んだ名前 value）、'word'（そのまま書いた名前か null・true・false）、'measure'（$ の名前 value）、
 *         'call'（関数 name と、中の節 parts。'like'・'ilike'・'in'・'is null' も、この形）、'minus'・'not'（中の節 part）、'power'・'pair'（左右の節 left・right と、'pair' では記号 sign） }
 */
export function parse(source) {
  const tokens = split(plain(source));
  let at = 0;
  const is = (value) => tokens[at] && ['sign', 'word'].includes(tokens[at].type) && tokens[at].value.toLowerCase() === value;
  const take = (value) => is(value) && !!++at;
  const expect = (value) => { if (!take(value)) throw new Problem(tokens[at] ? `「${tokens[at].value}」の前に「${value}」が必要です。` : `最後に「${value}」が足りません。`); };

  function level(depth) {
    if (depth === LEVELS.length) return sign();
    let left = level(depth + 1);
    for (;;) {
      const found = Object.keys(LEVELS[depth]).find((name) => take(name)), asked = !found && depth === COMPARISONS ? test(left) : null;
      if (!found && !asked) return left;
      left = asked ?? { type: 'pair', sign: found, left, right: level(depth + 1) };
    }
  }

  /** left の後ろの、LIKE・ILIKE・IN (…)・IS NULL と、その打ち消し（なければ null） */
  function test(left) {
    const start = at, isBlankTest = take('is'), isNot = take('not'), name = isBlankTest ? 'is null' : ['like', 'ilike', 'in'].find((word) => take(word));
    if (!name) { at = start; return null; }
    if (isBlankTest) expect('null');
    const made = { type: 'call', name, parts: [left, ...(isBlankTest ? [] : name === 'in' ? list() : [level(COMPARISONS + 1)])] };
    return isNot ? { type: 'not', part: made } : made;
  }

  /** かっこの中の、「,」で区切った並び */
  function list() {
    const parts = [];
    expect('(');
    if (take(')')) return parts;
    do parts.push(level(0)); while (take(','));
    expect(')');
    return parts;
  }

  function sign() {
    if (take('-')) return { type: 'minus', part: sign() };
    if (take('+')) return sign();
    if (take('not')) return { type: 'not', part: level(COMPARISONS) };
    const left = single();
    return take('^') ? { type: 'power', left, right: sign() } : left;
  }

  function single() {
    const token = tokens[at++];
    if (!token) throw new Problem('式が途中で終わっています。');
    const { type, value } = token;
    if (type === 'word' && is('(')) return call(value);
    if (type !== 'sign') return token;
    if (value !== '(') fail(`「${value}」の使い方が正しくありません。`);
    const inside = level(0);
    expect(')');
    return inside;
  }

  function call(name) {
    if (!Object.hasOwn(FUNCTIONS, name.toLowerCase())) fail(`「${name}」という関数はありません。`);
    const [least, most] = FUNCTIONS[name.toLowerCase()], parts = list();
    if (parts.length < least || parts.length > most) fail(`「${name}」のかっこの中の数が合いません（${least === most ? least : `${least}〜${most === 99 ? '' : most}`} 個）。`);
    return { type: 'call', name: name.toLowerCase(), parts };
  }

  if (!tokens.length) throw new Problem('式を入れてください。');
  const tree = level(0);
  if (at < tokens.length) throw new Problem(`「${tokens[at].value}」の前に、＋ や × などの記号が必要です。`);
  return tree;
}

/** 名前 name の付いたものを、names から探す → 番号（なければ -1）。大文字・小文字と、全角・半角は区別しない */
export const findName = (name, names) => names.findIndex((each) => key(each) === key(name));

/**
 * 式を読む → 計算する関数 (values（属性の値の並び）, number（番号。1から）, measure()（計測結果。使うときだけ呼ぶ）) → 値。読めない式では、理由を書いたエラーになる
 * fields：フィールドの一覧、geometry：'point' 'line' 'polygon'
 */
export function compile(source, fields, geometry) {
  const names = fields.map(({ name }) => name);
  const fieldOf = (name) => { const k = findName(name, names); return k < 0 ? null : ({ values }) => values[k] ?? null; };

  const measureOf = (name) => {
    if (key(name) === 'ID') return ({ number: id }) => id;
    const found = MEASURES[geometry].find(([title, , , ...others]) => findName(name, [title, ...others]) >= 0);
    if (!found) fail(`「$${name}」は、このレイヤでは使えません（使えるもの：${MEASURES[geometry].map(([title]) => `$${title}`).join('・')}・$id）。`);
    return ({ measure }) => { const result = measure(); return result && found[2](result); };
  };

  const build = {
    number: ({ value }) => () => value,
    text: ({ value }) => () => value,
    field: ({ value }) => fieldOf(value) ?? fail(`「${value}」というフィールドはありません。`),
    measure: ({ value }) => measureOf(value),
    word({ value }) {
      const field = fieldOf(value), word = value.toLowerCase();
      return field ?? (Object.hasOwn(WORDS, word) ? () => WORDS[word] : fail(`「${value}」というフィールドはありません。文字として入れるときは、'${value}' のように囲みます。`));
    },
    call({ name, parts }) { const run = TESTS[name] ?? FUNCTIONS[name][2], inside = parts.map(made); return (row) => run(...inside.map((part) => part(row))); },
    minus({ part }) { const inside = made(part), negate = numeric((x) => -x); return (row) => negate(inside(row)); },
    not({ part }) { const inside = made(part); return (row) => { const value = inside(row); return isBlank(value) ? null : !value; }; },
    power({ left, right }) { const [a, b] = [made(left), made(right)]; return (row) => power(a(row), b(row)); },
    pair({ sign, left, right }) { const [a, b] = [made(left), made(right)], calculate = LEVELS.find((level) => sign in level)[sign]; return (row) => calculate(a(row), b(row)); },
  };
  const made = (node) => build[node.type](node), run = made(parse(source));
  return (values, id, measure) => run({ values, number: id, measure });
}

function fail(message) { throw new Problem(message); }
