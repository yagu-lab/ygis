/** 解析・変換のツールの入力欄のうち、点・線・面と属性の表を使うもの：レイヤの一覧、キーの組、加える項目（書き方は、tool-dialog.js の説明にある） */
import { num } from '../core/format.js';
import { GEOMETRY_NAMES } from '../layers/vector-layer.js';
import { option } from './dialog.js';
import { h } from './dom.js';
import { filePicker } from './file-picker.js';
import { icon } from './icons.js';

/**
 * 'layers'：同じ種類のレイヤを、いくつも選ぶ一覧。レイヤパネルで選んでいるレイヤには、はじめからチェックを付けておく。選んだもののうち1つが「基準」で、値では、それが先頭になる。
 * 一番はじめにチェックの付いたものが基準になり、選び直せる。基準のチェックを外すと、残っている一番上のものへ移る
 */
export function layerChecks({ items, file }, { project, selection, open, changed }) {
  const rows = [], list = h('div.check-list'), part = h('input', { type: 'checkbox', checked: true }), partText = h('span'), partRow = h('label.check', {}, part, partText);
  let base = null, value;              // base：基準の行（まだ何も選んでいなければ null）、value：undefined なら、選び直したので、作り直す
  const change = () => { value = undefined; };
  /** 選んだ行。基準が先頭 */
  const chosen = () => (base ? [base, ...rows.filter((row) => row !== base && row.box.checked)] : []);
  const isSame = ({ layer }) => !base || layer.geometry === base.layer.geometry;
  /** 一覧に加える。isOn(レイヤ)：はじめから、チェックを付けておくか（基準と種類の違うものには付けない） */
  const add = (layers, isOn) => {
    const added = layers.map((layer) => {
      const row = { layer, told: h('span.small'), box: h('input', { type: 'checkbox', oninput: () => { if (row.box.checked) base ??= row; else if (row === base) base = rows.find(({ box }) => box.checked) ?? null; } }) };
      row.mark = h('input', { type: 'radio', name: 'base-layer', oninput: () => { base = row; } });
      row.node = h('div.layer-check', {}, h('label.check', {}, row.box, h('span', {}, layer.name), row.told), h('label.check', { title: 'このレイヤを基準にする' }, row.mark, '基準'));
      return row;
    });
    for (const row of added) if (isOn(row.layer) && isSame(row)) { row.box.checked = true; base ??= row; }
    rows.push(...added);
    list.append(...added.map(({ node }) => node));
    change();
  };
  add(items(project).map(({ layers: [layer] }) => layer), (layer) => project.picked.includes(layer));
  const files = filePicker({ file, text: 'ファイルを追加…', mixed: true }, { open, changed }, (layers) => add(layers, () => true));          // 自分で選んだファイルは、使うものとみなす
  /** 地物の一部が選択されているレイヤ */
  const partial = () => chosen().map(({ layer }) => layer).find(({ data, features }) => selection.layer?.data === data && selection.features.size < features.length);
  list.addEventListener('input', change);
  part.addEventListener('input', () => { change(); changed(); });
  return {
    input: list, below: [h('div', {}, files.button), files.status, partRow], close: files.close,
    read() {
      const some = part.checked && partial(), layers = chosen().map(({ layer }) => layer);
      if (value === undefined) value = layers.length ? { name: layers[0].name, layers, groups: layers.map((layer) => ({ layer, features: layer === some ? layer.features.filter((feature) => selection.features.has(feature)) : layer.features })) } : null;
      return value;
    },
    sync() {
      const some = partial();
      for (const row of rows) {
        const { layer, box, mark, told, node } = row;
        box.disabled = !isSame(row);
        mark.checked = row === base;
        node.classList.toggle('chosen', box.checked);
        told.textContent = box.disabled ? `（${GEOMETRY_NAMES[layer.geometry]}のため不可）` : `${GEOMETRY_NAMES[layer.geometry]} ${num(layer.features.length)} 件`;
      }
      partRow.hidden = !some;
      if (some) partText.textContent = `「${some.name}」は、選択した地物だけ（${num(selection.features.size)} 件）`;
    },
    problem: (given) => files.problem() || (given?.layers.length > 1 ? '' : '「入力レイヤ」を、2つ以上選んでください。'),
  };
}

const fieldOptions = ({ fields }, chosen) => fields.map(({ name }, k) => option(k, name, k === chosen));

/** 'keys'：2つの表を結び付ける、フィールドの組。どちらの表のキーかを、列の見出しに出す。はじめは、値から見当をつけておく */
export function keyPairs({ of: [left, right], sides, guess }, { changed }) {
  const list = h('div.key-pairs'), more = h('button', { type: 'button', onclick: () => { value = [...value, [0, 0]]; show(); changed(); } }, '＋ キーを追加');
  let layer, table, value = [];
  const head = (side, from) => h('div', {}, sides[side], h('span.small', {}, from.name));
  const show = () => list.replaceChildren(...(value.length ? [h('div.key-pair', {}, head(0, layer), '＝', head(1, table))] : []), ...value.map((pair, i) => {
    const choose = (side, from) => h('select', { 'aria-label': sides[side], oninput: (ev) => { value = value.map((each, k) => (k === i ? each.with(side, +ev.target.value) : each)); } }, fieldOptions(from, pair[side]));
    return h('div.key-pair', {}, choose(0, layer), '＝', choose(1, table),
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
