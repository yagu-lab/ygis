/** 解析・変換のツールの入力欄のうち、点・線・面と属性の表を使うもの：つなげるレイヤの一覧、キーの組、加える項目（書き方は、tool-dialog.js の説明にある） */
import { num } from '../core/format.js';
import { GEOMETRY_NAMES } from '../layers/vector-layer.js';
import { option } from './dialog.js';
import { h } from './dom.js';
import { filePicker } from './file-picker.js';
import { icon } from './icons.js';

/** 'layers'：同じ種類のレイヤを、いくつも選ぶ一覧。先にチェックを付けたものほど前になり、1つ目と種類の違うものは選べない */
export function layerChecks({ items, file }, { project, selection, open, changed }) {
  const rows = [], chosen = new Set(), list = h('div.check-list'), part = h('input', { type: 'checkbox', checked: true }), partText = h('span'), partRow = h('label.check', {}, part, partText);
  let value;                           // undefined なら、選び直したので、作り直す
  const change = () => { value = undefined; };
  const add = (layers, isOn) => {
    for (const layer of layers) {
      const box = h('input', { type: 'checkbox', oninput: () => { chosen[box.checked ? 'add' : 'delete'](layer); } }), told = h('span.small');
      if (isOn(layer)) chosen.add(layer);
      rows.push({ layer, box, told, node: h('label.check', {}, box, h('span', {}, layer.name), told) });
    }
    list.replaceChildren(...rows.map(({ node }) => node));
    change();
  };
  const isSame = (layer) => !chosen.size || layer.geometry === [...chosen][0].geometry;
  add(items(project).map(({ layers: [layer] }) => layer), (layer) => project.picked.includes(layer) && isSame(layer));
  const files = filePicker({ file, text: 'ファイルを追加…', mixed: true }, { open, changed }, (layers) => add(layers, isSame));
  /** 地物の一部が選択されているレイヤ */
  const partial = () => [...chosen].find(({ data, features }) => selection.layer?.data === data && selection.features.size < features.length);
  list.addEventListener('input', change);
  part.addEventListener('input', () => { change(); changed(); });
  return {
    input: list, below: [h('div', {}, files.button), files.status, partRow], close: files.close,
    read() {
      const some = part.checked && partial(), layers = [...chosen];
      if (value === undefined) value = layers.length ? { name: layers[0].name, layers, groups: layers.map((layer) => ({ layer, features: layer === some ? layer.features.filter((feature) => selection.features.has(feature)) : layer.features })) } : null;
      return value;
    },
    sync() {
      const some = partial();
      for (const { layer, box, told } of rows) {
        box.checked = chosen.has(layer);
        box.disabled = !isSame(layer);
        told.textContent = box.disabled ? `（${GEOMETRY_NAMES[layer.geometry]}のため不可）` : `${GEOMETRY_NAMES[layer.geometry]} ${num(layer.features.length)} 件`;
      }
      partRow.hidden = !some;
      if (some) partText.textContent = `「${some.name}」は、選択した地物だけ（${num(selection.features.size)} 件）`;
    },
    problem: (given) => files.problem() || (given?.layers.length > 1 ? '' : 'つなげるレイヤを、2つ以上選んでください。'),
  };
}

const fieldOptions = ({ fields }, chosen) => fields.map(({ name }, k) => option(k, name, k === chosen));

/** 'keys'：2つの表を結び付ける、フィールドの組。はじめは、値から見当をつけておく */
export function keyPairs({ of: [left, right], guess }, { changed }) {
  const list = h('div.key-pairs'), more = h('button', { type: 'button', onclick: () => { value = [...value, [0, 0]]; show(); changed(); } }, '＋ キーを追加');
  let layer, table, value = [];
  const show = () => list.replaceChildren(...value.map((pair, i) => {
    const choose = (side, from, label) => h('select', { 'aria-label': label, oninput: (ev) => { value = value.map((each, k) => (k === i ? each.with(side, +ev.target.value) : each)); } }, fieldOptions(from, pair[side]));
    return h('div.key-pair', {}, choose(0, layer, 'レイヤの項目'), '＝', choose(1, table, '表の項目'),
      h('button.icon-button', { type: 'button', title: 'このキーを外す', 'aria-label': 'このキーを外す', hidden: value.length < 2, onclick: () => { value = value.filter((_, k) => k !== i); show(); changed(); } }, icon('close')));
  }));
  return {
    input: list, below: h('div', {}, more), read: () => value,
    sync(values) {
      const [a, b] = [left, right].map((id) => values[id]?.layers[0]);
      if (a === layer && b === table) return;
      [layer, table] = [a, b];
      value = a && b ? guess(a, b) : [];
      show();
    },
  };
}

const NO_KEYS = [];
/** 'columns'：表から加える項目。はじめは、キー（except の欄）のほかの、すべて */
export function columnChecks({ of, except, accepts = () => true, mayBeEmpty = () => false, label }, { changed }) {
  const list = h('div.check-list'), all = (isOn) => h('button', { type: 'button', onclick: () => { boxes.forEach((box) => { box.checked = isOn; }); value = null; changed(); } }, isOn ? 'すべて選ぶ' : 'すべて外す');
  let table, keys = NO_KEYS, boxes = [], value = null, isFree = false;
  list.addEventListener('input', () => { value = null; });
  return {
    input: list, below: h('div.check-tools', {}, all(true), all(false)), read: () => value ??= boxes.flatMap(({ checked, disabled }, k) => (checked && !disabled ? [k] : [])),
    sync(values) {
      const next = values[of]?.layers[0], now = values[except] ?? NO_KEYS;
      isFree = mayBeEmpty(values);
      if (next !== table || now !== keys) {
        const used = new Set(now.map(([, k]) => k)), before = next === table ? new Set(keys.map(([, k]) => k)) : null;
        if (!before) {
          boxes = (next?.fields ?? []).map(() => h('input', { type: 'checkbox', checked: true }));
          list.replaceChildren(...boxes.map((box, k) => h('label.check', {}, box, h('span', {}, next.fields[k].name))));
        }
        boxes.forEach((box, k) => { if (used.has(k)) box.checked = false; else if (before?.has(k)) box.checked = true; });          // キーにした項目は外し、キーでなくなった項目は戻す
        [table, keys, value] = [next, now, null];
      }
      boxes.forEach((box, k) => { const isOut = !accepts(next.fields[k], values); if (box.disabled !== isOut) { box.disabled = isOut; value = null; } });
    },
    problem: (given) => (given.length || isFree ? '' : `「${label}」を選んでください。`),
  };
}
