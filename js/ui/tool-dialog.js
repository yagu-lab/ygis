/**
 * 解析・変換のツールの設定の小窓。ツールの parameters から、入力欄を自動で作る。
 *  parameters = [{ id, type, label, value（はじめの値）, info（ⓘ に出す説明 [題, 段落…]）, shown(値) → 出すか, usable(値) → 使えるか（使えない間は、灰色にする）, below(値) → 欄の下に添える部品, … }]。info から後ろは省ける。
 *  label・options などの関数は、ほかの欄を変えるたびに呼ばれる。渡す「値」には、自分より前の欄までが入っている。
 *   'layer'　：レイヤを選ぶ。accepts(レイヤ) → 選べるか、prefer(project) → 選択中のレイヤが選べないときに、最初に選んでおくもの
 *   'source'：もとのデータを、レイヤか、ファイル（レイヤには加えない）から選ぶ。items(project) → [{ name, layers }]、file：選べるファイル（loader.js の readAside）、one：1枚だけか、mixed：座標系の違うファイルをまとめて選べるか、none：「使わない」の文字（省くと、必ず選ぶ）、blank：はじめは何も選ばずに、出しておく文字、unlike：前の 'source' の欄（はじめは、それと違うレイヤを選んでおく。1つに決まらないときは、選ばずにおく）
 *     　　　　 値は { name, layers, features（面のときの、対象の地物。選択した地物だけにもできる） }。使わないときと、まだ選んでいないときは null
 *   'crs'　 ：'source' などの欄 of の座標系。情報から自動で決まり、選び直せる（座標系の違うファイルをまとめて選んだときは null で、ファイルごとの情報を使う）。of がなければ、選んでもらう座標系で、value(値, project) が、選び直されるまでの初めのもの。geographic：緯度・経度（WGS84）も、others：UTM なども選べるか
 *   'rasters'：いくつものラスタの一覧（順番に意味がある）。starts(project) → 初めから入れておくもの、items：'source' と同じ、stateOf(ラスタ, 一覧) → { text（説明）, trouble（使えない理由。よければ空） }。値は { name, layers }（空なら null）
 *   'formula'：ラスタの式。items：'source' と同じ、start(値, ラスタの一覧 [{ name, layer }]) → ひな型の式（key(値) が変わるたびに入れ直す）。値は { text, layers（式で使うラスタ）, names（その名前）, trouble（計算できない理由） }
 *   'layers'：同じ種類（点・線・面）のレイヤを、いくつも選ぶ一覧。その1つを「基準」にする。items・file：'source' と同じ。値は { name, layers（基準が先頭）, groups：[{ layer, features（使う地物） }] }（空なら null）
 *   'keys'　：2つの 'source' の欄 of = [左, 右] を結び付ける、フィールドの組。sides：[左, 右] の列の見出し、guess(左のレイヤ, 右のレイヤ) → はじめの値。値は [[左の列の番号, 右の列の番号]…]
 *   'columns'：'source' の欄 of のフィールドから、いくつも選ぶ。except：'keys' の欄（キーにしたものは、はじめは外しておく）、accepts(フィールド, 値) → 選べるか、mayBeEmpty(値) → 1つも選ばなくてよいか（どれも省ける）。値は列の番号の一覧
 *   'number'：数字。min・max・choices（候補）・unit・example（空欄のときに見せる例。関数でもよい）・blank（空欄のときの値。省くと、空欄にはできない）・recall(値) → 書き換えられるまで入れておく数（なければ null）・beside：欄の右に置く部品を作る関数
 *   'gaps'　：補う隙間の幅。'number' と同じ設定に、欄 of（'rasters'）の配置図と、「隙間を調べる」のボタン（inspect・stateOf。raster-fields.js の gapMap）が付く
 *   'text'　：文字　／　'check'：チェック　／　'choice'：選択肢。options(値) → [[値, 文字]]
 *   'name'　：書き出すファイルとレイヤの名前。value(値) → 書き換えられるまで、自動で付ける名前。どのツールにも1つ必要
 *  レイヤ・ラスタ・式・座標系・名前と、forgets の付いた欄のほかは、前に使った値を覚えておく。
 */
import { getSetting, setSetting } from '../core/settings.js';
import { canChooseFolder } from '../io/save-file.js';
import { CANCEL, openDialog } from './dialog.js';
import { h } from './dom.js';
import { info as infoButton } from './info.js';
import { folderField } from './save-place.js';
import { FIELDS, textOf } from './tool-fields.js';

const isKept = ({ type, forgets }) => !['layer', 'source', 'rasters', 'formula', 'layers', 'keys', 'columns', 'crs', 'name'].includes(type) && !forgets;

/** 1つの欄の、画面での並び：名前（と ⓘ）、入力欄（と、その右のもの）、下に添えるもの */
function rowOf({ spec, input, caption, above, beside, below, extra }) {
  const told = spec.info && infoButton(...spec.info);
  if (spec.type === 'check') return h('div.with-info', {}, h('label.check', {}, input, caption), told);
  input.id = `tool-field-${spec.id}`;
  return h('div.field', {}, h('div.with-info', {}, h('label', { htmlFor: input.id }, caption), told), above, h('div.tool-input', {}, input, beside), below, extra);
}

/**
 * 設定を尋ねる → { values：{ 欄の id: 値 }（出していない欄の値も入る）, folder：書き出すフォルダ（場所を別に選ぶときと、選べないブラウザでは null） }（キャンセルは null）
 * app = { project, selection, open（loader.js の readAside）, given（はじめから入れておくと決まっている値 { 欄の id: 値 }。'source' では、レイヤの一覧） }
 */
export async function askTool(tool, app) {
  const { project, given } = app, saved = getSetting(`tool.${tool.id}`, {}), note = h('p.small'), problem = h('p.problem', { role: 'alert' });
  const context = { ...app, changed: () => refresh() };
  const fields = tool.parameters.map((spec) => ({ spec, ...FIELDS[spec.type](spec, context, (isKept(spec) ? saved[spec.id] : null) ?? spec.value, given[spec.id]), caption: h('span'), extra: h('div.small.tool-extra') }));
  const isShown = ({ spec }, values) => spec.shown?.(values) ?? true, isUsable = ({ spec }, values) => spec.usable?.(values) ?? true;
  const read = () => {
    const values = {};
    for (const { spec, read: readOne, sync } of fields) {      // 前の欄の値で、後ろの欄の選択肢や名前が決まる
      sync?.(values);
      values[spec.id] = readOne();
    }
    return values;
  };
  const wrong = (values) => fields.filter((field) => isShown(field, values) && isUsable(field, values)).map((field) => field.problem?.(values[field.spec.id])).find(Boolean) ?? '';
  const place = folderField(), usesFolder = (values) => canChooseFolder() && !tool.single?.(values);
  let action;                            // 主なボタンの文字
  const refresh = () => {
    const values = read();
    for (const field of fields) {
      const { spec, caption, row, extra, note: noteOf } = field;
      caption.textContent = textOf(spec.label, values) + (noteOf?.() ?? '');
      row.hidden = !isShown(field, values);
      if (spec.usable) field.input.disabled = !isUsable(field, values);
      extra.replaceChildren(...[spec.below?.(values) ?? []].flat());
    }
    problem.textContent = '';
    note.textContent = wrong(values) ? '' : tool.note?.(values, project) ?? '';
    place.node.hidden = !usesFolder(values);
    action = canChooseFolder() && !usesFolder(values) ? '保存先を選んで書き出す…' : '書き出す';
    const button = note.closest('dialog')?.querySelector('.primary');
    if (button) button.textContent = action;
  };
  for (const field of fields) {
    field.row = rowOf(field);
    field.input.addEventListener('input', refresh);
  }
  refresh();
  const answer = await openDialog(tool.label, [fields.map(({ row }) => row), place.node, note, problem], [CANCEL, [action, async () => {
    const values = read();
    problem.textContent = wrong(values) || (tool.check?.(values, project) ?? '');
    if (problem.textContent || (usesFolder(values) && !await place.settle())) return undefined;
    setSetting(`tool.${tool.id}`, Object.fromEntries(tool.parameters.filter(isKept).map(({ id }) => [id, values[id]])));
    return { values, folder: usesFolder(values) ? place.folder : null };
  }, true]]);
  fields.forEach(({ close }) => close?.());
  return answer;
}
