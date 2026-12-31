/**
 * 属性検索：フィールドの値や、計測値（面積・長さなど）の条件に合う地物を選ぶ。
 *  「かんたん」は、条件を1行ずつ選んで作る。「式」は、自分で書く。「かんたん」から切り替えると、作った条件が、式になって入る。
 */
import { evaluator } from '../analysis/evaluate.js';
import { MEASURES } from '../analysis/expression.js';
import { num } from '../core/format.js';
import { Problem } from '../core/problem.js';
import { splitByValue } from '../layers/categories.js';
import { isNumeric } from '../layers/vector-layer.js';
import { option, segmented } from './dialog.js';
import { h } from './dom.js';
import { nameInFormula, partsButton } from './expression-parts.js';
import { fieldInput } from './field-input.js';
import { icon } from './icons.js';
import { opensMenu } from './menu.js';
import { layerSelect, openSearch, searchable, searchField } from './search-window.js';

const FRAME = { title: '属性検索', key: 'valueSearch', size: [520, 430] };
const SAMPLES = [['と等しい', " = ''"], ['どれかと等しい', " in ('', '')"], ['を含む', " like '%%'"], ['が空欄', ' is null'], ['かつ', ' and '], ['または', ' or ']];
const NUMBER = { type: 'N', length: 0, decimals: 0 };                // 数を入れる欄の型（小数のけた数や、整数だけの決まりは付けない）

/** 式に書く値 */
const written = (value) => (typeof value === 'string' ? `'${value.replaceAll("'", "''")}'` : String(value));
/** 文字の一部を探す形（% と _ は、その文字そのものとして探す） */
const part = (text, before, after) => written(`${before}${text.replace(/[%_\\]/g, '\\$&')}${after}`);
const sign = (text) => (value) => `${text} ${written(value)}`;
const BLANKS = [['が空欄', () => 'is null'], ['が空欄でない', () => 'is not null']], SAME = [['が次と等しい', sign('=')], ['が次と等しくない', sign('<>')]];
/** 値の種類 → 選べる条件 [画面の文字, (値) → 式の、名前の後ろの部分]（値を使わない条件は、引数なし） */
const TESTS = {
  text: [...SAME, ['が次を含む', (value) => `ilike ${part(value, '%', '%')}`], ['が次を含まない', (value) => `not ilike ${part(value, '%', '%')}`], ['が次で始まる', (value) => `ilike ${part(value, '', '%')}`], ...BLANKS],
  number: [...SAME, ['が次以上', sign('>=')], ['が次より大きい', sign('>')], ['が次以下', sign('<=')], ['が次より小さい', sign('<')], ...BLANKS],
  date: [['が次の日と同じ', sign('=')], ['が次の日以降', sign('>=')], ['が次の日以前', sign('<=')], ...BLANKS],
  bool: [SAME[0], ...BLANKS],
};
const kindOf = (field) => ({ L: 'bool', D: 'date' })[field.type] ?? (isNumeric(field) ? 'number' : 'text');

/** 条件に使えるもの：フィールドと計測値 → [{ label, name（式での名前）, kind, field, column（フィールドのとき） }] */
const subjectsOf = ({ fields, geometry }) => [
  ...fields.map((field, column) => ({ label: field.name, name: nameInFormula(field.name), kind: kindOf(field), field, column })),
  ...MEASURES[geometry].map(([name, hint]) => ({ label: `${name}（${hint.split(' ').at(-1)}）`, name: `$${name}`, kind: 'number', field: NUMBER })),
];

/** 条件の1行 → { node, read() → { text：式 } か、{ isBlank：値がまだない } か、{ problem：入れられない理由 } } */
function conditionRow(layer, changed, remove) {
  const subjects = subjectsOf(layer), { length } = layer.fields;
  const subject = h('select', { 'aria-label': 'フィールド' }, [['フィールド', 0, length], ['計測値', length]].map(([label, from, to]) => h('optgroup', { label, hidden: from === to }, subjects.slice(from, to).map((each, i) => option(from + i, each.label)))));
  const test = h('select', { 'aria-label': '条件' }), value = h('div.condition-value');
  let input, shown;                    // shown：いま出している条件の種類
  const current = () => subjects[subject.value], tests = () => TESTS[current().kind];
  /** そのフィールドに入っている値を選ぶメニュー */
  const values = () => {
    const groups = splitByValue(layer.features, current().column).filter((group) => group.value !== ''), others = groups.at(-1)?.value === null ? groups.pop() : null;
    return [...groups.map(({ value: text, features }) => ({ label: `${text}（${num(features.length)} 件）`, run: () => { input.node.value = text; changed(); } })),
      !groups.length && { note: '値が入っていません。' }, others && { note: '種類が多いため、数の多いものだけを出しています。' }].filter(Boolean);
  };
  const showSubject = () => {
    const { kind, field, column } = current();
    if (kind !== shown) {
      const [label] = TESTS[shown]?.[test.value] ?? [];
      test.replaceChildren(...tests().map(([text], i) => option(i, text, text === label)));
      shown = kind;
    }
    input = fieldInput(kind === 'number' ? NUMBER : field, null);
    input.node.setAttribute('aria-label', '値');
    value.replaceChildren(input.node, ...(column >= 0 && kind !== 'bool' && kind !== 'date' ? [opensMenu(h('button', { type: 'button', title: '入っている値から選ぶ', 'aria-label': '入っている値から選ぶ' }, '▾'), values)] : []));
  };
  const showTest = () => { value.hidden = !tests()[test.value][1].length; };
  subject.addEventListener('input', () => { showSubject(); showTest(); });
  test.addEventListener('input', showTest);
  showSubject();
  showTest();
  return {
    node: h('div.condition', {}, subject, test, value, h('button.icon-button', { type: 'button', title: 'この条件を外す', 'aria-label': 'この条件を外す', onclick: remove }, icon('close'))),
    read() {
      const { name } = current(), [, write] = tests()[test.value], entered = write.length ? input.read() : {};
      if (entered.problem) return { problem: `${current().label}：${entered.problem}` };
      return entered.value === null ? { isBlank: true } : { text: `${name} ${write(entered.value)}` };
    },
  };
}

export function searchValues(app) {
  const { project, results } = app, layers = searchable(project), target = layerSelect(layers, project.selected);
  let rows = [], mode = 'easy', given = '';                          // given：「かんたん」から写した式
  const list = h('div.conditions'), joint = h('select', { 'aria-label': '条件の組み合わせ' }, option('and', 'すべてに合う'), option('or', 'どれかに合う'));
  const formula = h('textarea.formula', { rows: 4, spellcheck: false, autocomplete: 'off', 'aria-label': '式' });

  /** 条件を、1つの式にする。そろっていない条件があれば '' */
  const textOf = (all) => (all.every(({ text }) => text) ? all.map(({ text }) => text).join(` ${joint.value} `) : '');
  const showRows = () => {
    list.replaceChildren(...rows.map(({ node }) => node));
    joint.hidden = rows.length < 2;
    for (const { node } of rows) node.lastChild.hidden = rows.length < 2;
  };
  const addRow = () => {
    const row = conditionRow(target.layer, () => changed(), () => { rows = rows.filter((each) => each !== row); showRows(); changed(); });
    rows.push(row);
    showRows();
  };
  const easy = h('div.search-page', {}, list, h('div.condition-foot', {}, h('button', { type: 'button', onclick: () => { addRow(); changed(); } }, '＋ 条件を追加'), joint));
  const own = h('div.search-page', {}, formula, h('div', {}, partsButton(formula, () => target.layer, SAMPLES, (insert) => [{ label: '入っている値', items: () => target.layer.fields.map(({ name }, k) => ({ label: name,
    items: () => splitByValue(target.layer.features, k).filter(({ value }) => value).map(({ value }) => ({ label: value, run: () => insert(isNumeric(target.layer.fields[k]) ? value : written(value)) })) })) }])));
  const modes = segmented('条件の作り方', [['easy', 'かんたん'], ['formula', '式']], (next) => { mode = next; showMode(); changed(); });
  const showMode = () => {
    modes.sync(mode);
    easy.hidden = mode !== 'easy';
    own.hidden = mode === 'easy';
    const text = textOf(rows.map((row) => row.read()));
    if (mode === 'formula' && text && text !== given) formula.value = given = text;
  };
  const restart = () => { rows = []; given = formula.value = ''; addRow(); };
  target.input.addEventListener('input', restart);

  const start = () => {
    const all = mode === 'easy' ? rows.map((row) => row.read()) : [], trouble = all.find(({ problem }) => problem), text = mode === 'easy' ? textOf(all) : formula.value.trim();
    if (trouble) throw new Problem(trouble.problem);
    if (!text) return null;
    const valueOf = evaluator(target.layer, text, project.terrain, results.settings.span);
    return (feature, number) => {
      const value = valueOf(feature, number);
      if (value !== null && typeof value !== 'boolean') throw new Problem('答えが「合う・合わない」になる式を入れてください（例：= や > で、値と比べる）。');
      return !!value;
    };
  };
  restart();
  showMode();
  const changed = openSearch({ ...FRAME, read: () => ({ layer: target.layer, start }), nodes: [
    searchField('レイヤ', target.input),
    searchField('条件', modes.node, '「かんたん」は、フィールドの値や計測値の条件を、並べて作ります。「式」に切り替えると、作った条件が式になって入り、続きを自由に書けます。',
      '文字の大文字・小文字は、「含む」「で始まる」では区別しません。空欄の地物は、「が空欄」で選びます（「等しくない」「含まない」には入りません）。',
      '式では、= <> > < >= <=、like（% は何文字でも、_ は1文字）、in (…)、is null、and、or、not と、フィールド計算と同じ関数・計測値が使えます。'),
    easy, own,
  ] }, app);
}
