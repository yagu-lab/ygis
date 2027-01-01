/** 編集の小窓 */
import { num } from '../core/format.js';
import { isLongName, nameLimit } from '../io/dbf.js';
import { canChooseFolder } from '../io/save-file.js';
import { fitsSjis } from '../io/text.js';
import { GEOMETRY_NAMES, isNumeric } from '../layers/vector-layer.js';
import { CANCEL, openDialog, option, segmented } from './dialog.js';
import { crsOptions, encodingOptions, lastCrs } from './dialogs.js';
import { h } from './dom.js';
import { info } from './info.js';
import { FIELD_TYPES, fieldInput, fitValue, showValue } from './field-input.js';
import { icon } from './icons.js';
import { PICKING, savePlace } from './save-place.js';

const problemLine = () => h('p.problem', { role: 'alert' });

/** フィールド名として使えない理由（使えるなら空）。others：ほかのフィールドの名前、encoding：ファイルの文字コード（漢字1文字は、UTF-8 で半角3つ分、Shift_JIS で2つ分） */
export function fieldNameProblem(name, others, encoding = 'utf-8') {
  if (!name) return 'フィールド名を入れてください。';
  if (encoding === 'shift_jis' && !fitsSjis(name)) return `「${name}」に、Shift_JIS では書けない文字があります。`;
  if (isLongName(name, encoding)) return `「${name}」は長すぎます。${nameLimit(encoding)}までにしてください。`;
  return others.some((other) => other.toUpperCase() === name.toUpperCase()) ? `「${name}」は、すでにあります。` : '';
}

const isWithin = (value, range) => !range || (Number.isInteger(value) && value >= range[0] && value <= range[1]);

/**
 * フィールドの、名前・型・長さ・小数桁数の入力欄 → { nodes, read() → { field, problem（長さなどが使えない理由。使えるなら空） } }
 * frames：長さ・小数桁数の入力欄に、見出しを付ける関数（省くと、入力欄だけ）。要らない欄は、見出しごと隠す
 */
function fieldRow(name = '', frames = [(input) => input, (input) => input]) {
  const nameInput = h('input', { type: 'text', value: name, placeholder: '例：樹種', autocomplete: 'off', 'aria-label': 'フィールドの名前' });
  const typeInput = h('select', { 'aria-label': '型', onchange: () => reset() }, Object.entries(FIELD_TYPES).map(([id, { label }]) => option(id, label)));
  const length = h('input', { type: 'number', step: 1, 'aria-label': '長さ' }), places = h('input', { type: 'number', step: 1, 'aria-label': '小数桁数' });
  const boxes = [length, places].map((input, i) => frames[i](input));
  /** 型を選んだら、その型の初めの値にする（決めることのない欄は、見せない） */
  const reset = () => {
    const { field, lengths, places: range } = FIELD_TYPES[typeInput.value];
    for (const [box, input, limits, value] of [[boxes[0], length, lengths, field.length], [boxes[1], places, range, field.decimals]]) {
      box.hidden = !limits;
      if (limits) Object.assign(input, { value, min: limits[0], max: limits[1], title: limits.join('〜') });
    }
  };
  reset();
  return { nodes: [nameInput, typeInput, ...boxes], read() {
    const { label, field, lengths, places: range } = FIELD_TYPES[typeInput.value], size = lengths ? length.valueAsNumber : field.length, decimals = range ? places.valueAsNumber : 0;
    const problem = !isWithin(size, lengths) ? `${label}のフィールドの長さは、${lengths.join('〜')} の数で入れてください。` : !isWithin(decimals, range) ? `小数桁数は、${range.join('〜')} の数で入れてください。`
      : range && decimals > size - 2 ? '長さは、小数桁数より2以上大きくしてください（整数部と小数点の分）。' : '';
    return { field: { name: nameInput.value.trim(), type: field.type, length: size, decimals }, problem };
  } };
}

const lengthInfo = () => info('長さと小数桁数', '半角で数えた文字数です（漢字1文字は、Shift_JIS で 2、UTF-8 で 3）。小数点も1文字と数えます。', '足りないときは、保存するときに自動で広げます。');

/**
 * 「新規シェイプファイルレイヤ」の画面 → create の結果（キャンセルは null）。
 * epsg：地図の座標系（まだ決まっていなければ null）、
 * create({ folder, name, geometry, fields, epsg, encoding, editing（続けて編集するか） })：ファイルを作る関数。作れなかったら { problem（理由） } を返す（画面は開いたままにして、直してもらう）
 */
export function askNewLayer({ epsg, create }) {
  const problem = problemLine(), place = savePlace('新しいレイヤ');
  // 文字コード・ジオメトリ型・座標系
  let geometry = 'polygon';
  const kinds = segmented('ジオメトリ型', [['point', '● ポイント'], ['line', '╱ ライン'], ['polygon', '⬟ ポリゴン']], (value) => { geometry = value; kinds.sync(value); });
  kinds.sync(geometry);
  const encoding = h('select', {}, encodingOptions()), crsNote = h('p.small', { hidden: true }, '地図と違う座標系です。座標は、自動で変換して保存します。');
  const crs = h('select', { onchange: () => { crsNote.hidden = !epsg || +crs.value === epsg; } }, crsOptions(epsg ?? lastCrs(), !!epsg));
  // フィールド
  const rows = new Map(), heads = ['名前', '型', '長さ', '小数桁数'].map((text) => h('span', {}, text)), list = h('div.field-rows', { onchange: () => showHeads() }, h('div.field-row.field-head', {}, heads));
  /** 「長さ」「小数桁数」の見出しは、その欄のあるフィールドがあるときだけ出す */
  const showHeads = () => { for (const k of [2, 3]) heads[k].hidden = [...rows.values()].every(({ nodes }) => nodes[k].hidden); };
  const add = (label) => {
    const row = fieldRow(label), node = h('div.field-row', {}, row.nodes, h('button.icon-button', { type: 'button', title: '削除', onclick: () => { rows.delete(node); node.remove(); showHeads(); } }, icon('trash')));
    rows.set(node, row);
    list.append(node);
    showHeads();
    return row;
  };
  add('名称');

  const make = (editing) => async () => {
    const file = place.name, chosen = [...rows.values()].map((row) => row.read()), names = chosen.map(({ field }) => field.name);
    problem.textContent = !file ? 'ファイル名を入れてください。' : chosen.map((each, i) => fieldNameProblem(names[i], names.slice(0, i), encoding.value) || each.problem).find(Boolean) ?? '';
    if (problem.textContent || !await place.settle()) return undefined;
    const made = await create({ folder: place.folder, name: file, geometry, fields: chosen.map(({ field }) => field), epsg: +crs.value, encoding: encoding.value, editing });
    problem.textContent = made?.problem ?? '';
    return made && !made.problem ? made : undefined;
  };
  const answer = openDialog('新規シェイプファイルレイヤ', [
    place.nodes, h('label.field', {}, '文字コード', encoding), h('div.field', {}, 'ジオメトリ型', kinds.node), h('label.field', {}, '座標系', crs), crsNote,
    h('div.field', {}, h('span', {}, 'フィールド', lengthInfo()), list, h('div', {}, h('button', { type: 'button', onclick: () => add().nodes[0].focus() }, '＋ フィールドを追加'))), problem,
  ], [CANCEL, ['作成', make(false)], ['作成（編集開始）', make(true), true]]);
  place.input.select();
  return answer;
}

/** 加えるフィールド → { name, type, length, decimals }（キャンセルは null）。names：いまあるフィールドの名前、encoding：ファイルの文字コード */
export function askField(names, encoding) {
  const row = fieldRow('', [(input) => h('label.field', {}, h('span', {}, '長さ', lengthInfo()), input), (input) => h('label.field', {}, '小数桁数', input)]), problem = problemLine(), [name, type, ...sizes] = row.nodes;
  const answer = openDialog('フィールドの追加', [h('label.field', {}, '名前', name), h('label.field', {}, '型', type),
    h('div.field-sizes', {}, sizes), problem], [CANCEL, ['追加', () => {
    const { field, problem: trouble } = row.read();
    problem.textContent = fieldNameProblem(field.name, names, encoding) || trouble;
    return problem.textContent ? undefined : field;
  }, true]]);
  name.focus();
  return answer;
}

/** 消すフィールドを選んでもらう → 番号の一覧（キャンセルは null）。names：いまあるフィールドの名前 */
export function askRemoveFields(names) {
  const checks = names.map(() => h('input', { type: 'checkbox' })), problem = problemLine();
  return openDialog('フィールドの削除', [
    h('div.check-list', {}, names.map((name, i) => h('label.check', {}, checks[i], name))), problem,
  ], [CANCEL, ['削除', () => {
    const chosen = names.map((_, i) => i).filter((i) => checks[i].checked);
    problem.textContent = chosen.length ? '' : 'フィールドを選んでください。';
    return chosen.length ? chosen : undefined;
  }, true]]);
}

/** 描き終えた地物の属性を入力してもらう → 値の並び（キャンセルは null）。initial：初めに入れておく値の並び */
export function askAttributes(layer, initial = []) {
  const inputs = layer.fields.map((field, k) => fieldInput(field, initial[k] ?? null)), problem = problemLine();
  const answer = openDialog(`${layer.name}：属性の入力`, [inputs.map(({ node }, k) => h('label.field', {}, layer.fields[k].name, node)), problem], [
    CANCEL, ['OK', () => {
      const results = inputs.map((input) => input.read()), wrong = results.findIndex((r) => r.problem);
      problem.textContent = wrong < 0 ? '' : `${layer.fields[wrong].name}：${results[wrong].problem}`;
      return wrong < 0 ? results.map((r) => r.value) : undefined;
    }, true]], 'slim');
  inputs[0]?.node.focus();
  return answer;
}

/**
 * 結合した地物に残す属性を決めてもらう → { base（もとにする地物）, values（値の並び） }（キャンセルは null）
 * features：まとめる地物、first：初めに選んでおく、もとにする地物
 */
export function askMerge(layer, features, first) {
  const { fields } = layer, valueOf = (feature, k) => feature.values[k] ?? null, numberOf = (feature) => `${layer.features.indexOf(feature) + 1} 番`;
  const rows = fields.map((field, k) => {
    const values = [...new Set(features.map((feature) => valueOf(feature, k)))].filter((value) => value !== null), numbers = features.map((feature) => valueOf(feature, k)).filter((value) => typeof value === 'number');
    const choices = [...values.map((value) => [showValue(value), value]), ...(isNumeric(field) && numbers.length > 1 ? [[`合計 ${showValue(fitValue(numbers.reduce((a, b) => a + b), field))}`, fitValue(numbers.reduce((a, b) => a + b), field)]] : []), ['（空欄）', null]];
    const input = h('select', { 'aria-label': field.name }, choices.map(([label], i) => option(i, label)));
    return { input, set: (value) => { input.value = choices.findIndex((choice) => choice[1] === value); }, read: () => choices[+input.value][1] };
  });
  const takeFrom = (feature) => rows.forEach((row, k) => row.set(valueOf(feature, k)));
  const base = h('select', { onchange: () => takeFrom(features[+base.value]) }, features.map((feature, i) => option(i, [numberOf(feature), ...feature.values.map(showValue).filter(Boolean).slice(0, 3)].join('　'), feature === first)));
  takeFrom(first);
  return openDialog('選択地物を結合', [
    h('p', {}, `選択中の ${features.length} 件を、1つの地物にまとめます。`),
    h('label.field', {}, 'もとにする地物', base),
    h('table.merge-table', {}, h('tr', {}, h('th', {}, 'フィールド'), h('th', {}, '残す値')), fields.map(({ name }, k) => h('tr', {}, h('th', {}, name), h('td', {}, rows[k].input)))),
  ], [CANCEL, ['結合', () => ({ base: features[+base.value], values: rows.map((row) => row.read()) }), true]]);
}

/** 編集を終えるとき、保存していない変更をどうするか → 'save' 'discard' null（キャンセル。編集を続ける） */
export const askLeaveEdit = (layer) => openDialog('レイヤの編集', [
  h('p', {}, `「${layer.name}」に、保存していない変更があります。`),
], [CANCEL, ['変更を破棄', () => 'discard'], ['保存', () => 'save', true]]);

/** レイヤの保存のしかた → 'overwrite' 'folder' 'zip'（フォルダを選べないブラウザのときだけ） null（キャンセル）。obstacle：上書きできない理由（できるなら空） */
export function askSaveLayer(layer, obstacle) {
  const actions = [CANCEL, canChooseFolder() ? ['フォルダへ保存…', () => 'folder', !!obstacle] : ['ZIP で保存', () => 'zip', !!obstacle]];
  if (!obstacle) actions.push(['元のファイルに上書き', () => 'overwrite', true]);
  return openDialog('レイヤ保存', [
    h('p', {}, `「${layer.name}」（${GEOMETRY_NAMES[layer.geometry]} ${num(layer.features.length)} 件）を保存します。`),
    h('p', {}, obstacle ? `元のファイルには上書きできません：${obstacle}` : `上書きするファイル：${layer.fileName}`),
    canChooseFolder() && h('p', {}, '「フォルダへ保存…」では、選んだフォルダに、新しい .shp 一式を書き出します。', info('保存先のフォルダ', PICKING)),
  ], actions);
}

export const askOverwrite = (text) => openDialog('上書きの確認', [h('p', {}, text)], [['キャンセル', () => false], ['上書き', () => true, true]]);
