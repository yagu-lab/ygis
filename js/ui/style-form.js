/** レイヤの「シンボロジ」（見た目）と「ラベル」：種類（高さのラスタ・点線面・写真・背景図・水の流れ）ごとの設定欄。どれも { nodes, sync（表示を今の設定にそろえる関数） } を返す */
import { loadStyle, saveQml, saveStyle } from '../app/style-files.js';
import { num } from '../core/format.js';
import { MOST_CATEGORIES, numbersIn, suggestField } from '../layers/categories.js';
import { hasFill, isNumeric } from '../layers/vector-layer.js';
import { decimalsOf, equalClasses, evenClasses, isAsChosen, paletteClasses } from '../map/color-ramps.js';
import { categoryList } from './category-list.js';
import { classCount, classList, NUMBER_NOTE, numberFields, rampOptions } from './class-form.js';
import { colorField } from './color-field.js';
import { option, segmented } from './dialog.js';
import { h } from './dom.js';
import { flowForm } from './flow-form.js';
import { button, percent, runAll, slider } from './form-parts.js';
import { info } from './info.js';
import { rasterForm } from './raster-form.js';

const MANY_CLASSES = 5;                  // 段階にしたときの、初めの階級の数
const NUMBERING = /(id|no\.?|番号|コード)$/i;      // 大きさに意味のない、番号のフィールドの名前

/** 見た目の設定欄。どの種類でも、一番上は不透明度（ラスタでは、その前に種類） */
export function styleForm(layer, project, view) {
  const form = { dem: rasterForm, vector: vectorForm, photo: imageForm, tile: imageForm, flow: flowForm }[layer.type](layer, project, view), updates = [form.sync];
  const opacity = slider(updates, layer, (changes) => project.setDisplay(layer, changes), ['不透明度', 'opacity', 0, 100, 1, percent, 100]);
  return { nodes: [opacity, ...form.nodes], sync: runAll(updates) };
}

/** 「スタイルファイル」の欄：見た目の設定を、ファイルに保存する・ファイルから読み込むボタン（スタイルファイルのない種類では null）。report(種類, 題, 説明)：結果の知らせ方 */
export function styleFileBox(layer, project, report) {
  if (!['dem', 'vector'].includes(layer.type)) return null;
  /** 1行目に名前（細いときは、2つに分けた所で折り返す）、その下に拡張子 */
  const fileButton = (words, extension, run) => h('button', { type: 'button', onclick: () => run(layer, report, project) }, words.map((word) => h('span', {}, word)), h('small', {}, extension));
  return h('fieldset.style-files', {}, h('legend', {}, 'スタイルファイル', info('スタイルファイル',
    'データと同じ名前で、同じフォルダに置くと、読み込むときに自動で使います（例：data.shp と data.yml）。', '.yml と .qml の両方があるときは、.yml を使います。')),
  h('div.style-buttons', {}, h('div', {},
    fileButton(['スタイルを', '保存'], '（.yml）', saveStyle),
    fileButton(['スタイルを', '読み込む'], '（.yml/.qml）', loadStyle),
    fileButton(['QGIS形式で', '書き出す'], '（.qml）', saveQml))));
}

/** 点・線・面：塗り分け（単一色・カテゴリ色・段階）と、「塗り」（左）「線」（右） */
function vectorForm(layer, project) {
  const { style, geometry } = layer, updates = [], set = (changes) => project.setStyle(layer, changes), isLine = geometry === 'line';
  /** 色の欄。カテゴリや階級の色が付く所（isTinted）では、代わりに、そのことを示す */
  const color = (key, isTinted) => {
    const field = colorField(key === 'color' ? '線の色' : '塗りの色', (value) => set({ [key]: value })), note = h('span.small');
    updates.push(() => {
      field.show(style[key]);
      field.node.hidden = !!layer.categories && isTinted();
      note.hidden = !field.node.hidden;
      note.textContent = style.graded ? '段階ごと' : 'カテゴリごと';
    });
    return h('div.color-field', {}, '色', field.node, note);
  };
  const width = slider(updates, style, set, ['太さ', 'width', isLine ? 0.5 : 0, 12, 0.5, (value) => (value ? `${num(value, 1)} px` : 'なし')]);
  const thickest = isLine ? slider(updates, style, set, ['最大の太さ', 'topWidth', 0, 12, 0.5, (value) => (value ? `${num(value, 1)} px` : '同じ')], 'いちばん上の階級の太さ。その間の階級は、少しずつ太くなります') : null;
  if (thickest) updates.push(() => { thickest.hidden = !style.graded; });
  const line = h('fieldset', {}, h('legend', {}, { line: '線', polygon: '線（輪郭）', point: '線（縁）' }[geometry]), color('color', () => !hasFill(layer)), width, thickest);
  const nodes = [groupFields(updates, layer, set)];
  if (geometry === 'point') nodes.push(slider(updates, style, set, ['点の大きさ', 'size', 4, 30, 1, (value) => `${value} px`]), heightField(layer, updates, set));
  if (isLine) nodes.push(line, majorLines(layer, updates, set));
  else {
    const fill = h('input', { type: 'checkbox', onchange: () => set({ fill: fill.checked }) });
    const parts = h('fieldset.plain', {}, color('fillColor', () => true), slider(updates, style, set, ['不透明度', 'fillOpacity', 5, 100, 5, percent, 100]));
    updates.push(() => { fill.checked = style.fill; parts.hidden = !style.fill; });
    nodes.push(h('div.paint-columns', {}, h('fieldset', {}, h('legend', {}, '塗り'), h('label.check', {}, fill, '中を塗る'), parts), line));
  }
  return { nodes: nodes.filter(Boolean), sync: runAll(updates) };
}

/** 塗り分け：「単一色」「カテゴリ色」「段階」の切り替えと、カテゴリか階級の一覧 */
function groupFields(updates, layer, set) {
  const { style, fields } = layer, has = (wanted) => fields.some(({ name }) => name === wanted), numeric = fields.filter(isNumeric), wayOf = () => (style.graded ? 'graded' : style.categorized ? 'categorized' : 'single');
  const grades = numeric.length || style.graded ? gradeFields(updates, layer, numeric, set) : null;
  const method = segmented('塗り分け', [['single', '単一色'], ['categorized', 'カテゴリ色'], ...(grades ? [['graded', '段階']] : [])], (way) => {
    if (way === wayOf()) return;
    layer.expanded = way !== 'single';                 // 凡例を、レイヤパネルに開いて見せる
    set({ categorized: way === 'categorized', graded: way === 'graded', ...(way === 'categorized' && !has(style.categoryField) && { categoryField: suggestField(layer), categories: [] }), ...(way === 'graded' && !has(style.gradeField) && grades.first()) });
  });
  const missing = option('', 'フィールドを選んでください');
  const field = h('select', { onchange: () => set({ categoryField: field.value, categories: [] }) }, missing, fields.map(({ name }) => option(name, name)));
  const chooser = h('label.named-select', {}, 'フィールド', field), list = categoryList(layer, set), many = h('p.small', {}, `値の種類が多いため、数の多い ${MOST_CATEGORIES} 種類のほかは、「そのほか」にまとめています。`);
  updates.push(() => {
    const categories = (style.categorized && layer.categories) || [], isKnown = has(style.categoryField);
    method.sync(wayOf());
    if (grades) grades.node.hidden = !style.graded;
    chooser.hidden = !style.categorized;
    list.node.hidden = !categories.length;
    missing.hidden = isKnown;
    field.value = isKnown ? style.categoryField : '';
    many.hidden = categories.at(-1)?.value !== null;
    list.sync(categories);
  });
  const noFields = !fields.length && !style.categorized;
  return h('fieldset', { disabled: noFields, title: noFields ? 'フィールドがないため、カテゴリ色は使えません' : null }, h('legend', {}, '塗り分け'), method.node, chooser, list.node, many, grades?.node ?? null);
}

/** 「段階」の設定：数値のフィールド・色・階級の一覧 → { node, first()：初めて段階にするときの設定 } */
function gradeFields(updates, layer, numeric, set) {
  const { style, fields } = layer, valuesOf = (name) => numbersIn(layer.features, fields.findIndex((field) => field.name === name));
  /** 階級に分け直す。divide：分け方（equalClasses か evenClasses） */
  const ways = { equal: (values, look, count) => equalClasses({ ...look, min: values[0], max: values.at(-1) }, count), even: evenClasses };
  let way = 'equal';
  const divide = (name, count) => {
    const values = valuesOf(name);
    return values.length ? { classes: ways[way](values, style, count) } : {};
  };
  const redivide = (chosen, count = style.classes.colors.length) => { way = chosen; set(divide(style.gradeField, count)); };

  const missing = option('', 'フィールドを選んでください');
  const field = h('select', { onchange: () => set({ gradeField: field.value, unit: '', decimals: -1, ...divide(field.value, style.classes.colors.length) }) }, missing, numeric.map(({ name }) => option(name, name)));
  const own = option('', 'カスタム'), palette = h('select', { onchange: () => set({ palette: palette.value, classes: { ...style.classes, colors: paletteClasses(palette.value, style.classes, style.reversed).colors } }) }, own, rampOptions());
  const reversed = h('input', { type: 'checkbox', onchange: () => set({ reversed: reversed.checked, classes: { ...style.classes, colors: style.classes.colors.toReversed() } }) });
  updates.push(() => {
    const isKnown = numeric.some(({ name }) => name === style.gradeField);
    missing.hidden = isKnown;
    field.value = isKnown ? style.gradeField : '';
    own.hidden = isAsChosen({ ...style, classes: { limits: style.classes.limits, colors: style.classes.colors } });
    palette.value = own.hidden ? style.palette : '';
    reversed.checked = style.reversed;
  });
  const node = h('fieldset.plain', {}, h('label.named-select', {}, 'フィールド', field), h('label.named-select', {}, '段階の色', palette),
    classCount(updates, style, (count) => redivide(way, count)),
    h('div.buttons', {}, button('等間隔で分ける', () => redivide('equal')), button('同じ数ずつ分ける', () => redivide('even'))),
    numberFields(updates, style, set, [NUMBER_NOTE], { automatic: (look) => decimalsOf({ ...look, classed: true }) }), classList(updates, style, set), h('label.check', {}, reversed, '色の並びを逆にする'));
  return { node, first: () => {
    const varied = numeric.filter((each) => { const values = valuesOf(each.name); return values[0] < values.at(-1); }), { name } = varied.find((each) => !NUMBERING.test(each.name)) ?? varied[0] ?? numeric[0];
    return { gradeField: name, ...divide(name, MANY_CLASSES) };
  } };
}

/** 点・線・面の「ラベル」：属性の文字を、地図の上に出す */
export function labelForm(layer, project) {
  const { style, fields } = layer, updates = [], set = (changes) => project.setStyle(layer, changes);
  if (!fields.length) return { nodes: [h('p.small', {}, 'フィールドがありません。')], sync() {} };
  const on = h('input', { type: 'checkbox', onchange: () => set({ labels: on.checked, labelField: field.value }) });
  const field = h('select', { onchange: () => set({ labelField: field.value, labelUnit: '', labelDecimals: -1 }) }, fields.map(({ name }) => option(name, name)));
  const numbers = numberFields(updates, style, set, ['数値のフィールドの、小数桁数と、うしろに付ける単位です（例：1.85 ha）。小数桁数を空にすると、値をそのまま出します。'], { unit: 'labelUnit', decimals: 'labelDecimals', automatic: () => '' });
  const color = colorField('文字の色', (labelColor) => set({ labelColor }));
  updates.push(() => {
    on.checked = style.labels;
    field.value = fields.some(({ name }) => name === style.labelField) ? style.labelField : fields[0].name;
    color.show(style.labelColor);
    details.disabled = !style.labels;
    halo.checked = style.labelHalo;
    haloColor.show(style.labelHaloColor);
    haloParts.disabled = !style.labelHalo;
  });
  const halo = h('input', { type: 'checkbox', onchange: () => set({ labelHalo: halo.checked }) }), haloColor = colorField('ハローの色', (labelHaloColor) => set({ labelHaloColor }));
  const haloParts = h('fieldset.plain', {}, h('div.color-field', {}, 'ハローの色', haloColor.node), slider(updates, style, set, ['ハローの幅', 'labelHaloWidth', 0.5, 5, 0.5, (value) => `${num(value, 1)} px`]));
  const details = h('fieldset.plain', {},
    h('fieldset', {}, h('legend', {}, 'ラベル'), h('label.field', {}, 'フィールド', field), numbers, slider(updates, style, set, ['文字の大きさ', 'labelSize', 8, 30, 1, (v) => `${v} px`]), h('div.color-field', {}, '文字の色', color.node)),
    h('fieldset', {}, h('legend', {}, 'ハロー'), h('label.check', {}, halo, 'ハローを付ける'), haloParts));
  return { nodes: [h('label.check', {}, on, 'ラベルを表示する'), h('div.label-parts', {}, details)], sync: runAll(updates) };
}

/** 3D で点を置く高さ：地面の上か、標高の入ったフィールド。数値のフィールドがなければ null */
function heightField({ style, fields }, updates, set) {
  const names = fields.filter((field) => isNumeric(field) || field.name === style.heightField).map(({ name }) => name);
  if (!names.length) return null;
  const field = h('select', { onchange: () => set({ heightField: field.value }) }, option('', '地面の上'), names.map((name) => option(name, name)));
  updates.push(() => { field.value = names.includes(style.heightField) ? style.heightField : ''; });
  return h('label.named-select', {}, '3D の高さ', field);
}

/** 等高線の計曲線（決めた標高ごとに太く描く線）の設定。数値のフィールドがなければ null */
function majorLines({ style, fields }, updates, set) {
  const names = fields.filter(isNumeric).map((f) => f.name);
  if (!names.length) return null;
  const field = h('select', { onchange: () => set({ majorField: field.value, majorStep: style.majorStep || 5 }) }, option('', '使わない'), names.map((name) => option(name, name)));
  const step = h('input', { type: 'number', min: 0, step: 'any', 'aria-label': '計曲線の間隔', onchange: () => { if (step.valueAsNumber > 0) set({ majorStep: step.valueAsNumber }); else step.value = style.majorStep; } });
  const every = h('label.field', {}, '計曲線の間隔（m）', step);
  updates.push(() => {
    field.value = names.includes(style.majorField) ? style.majorField : '';
    step.value = style.majorStep;
    every.hidden = !field.value;
  });
  return h('fieldset', {}, h('legend', {}, '計曲線'), h('label.field', {}, '標高のフィールド', field), every);
}

/** 写真と背景図：不透明度のほかに、決めることはない */
const imageForm = () => ({ nodes: [], sync() {} });
