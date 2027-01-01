/** 空間検索：ほかのレイヤ（か、同じレイヤの、ほかの地物）との、位置の関係で、地物を選ぶ */
import { RELATIONS, relationTo } from '../analysis/relations.js';
import { num } from '../core/format.js';
import { Problem } from '../core/problem.js';
import { option } from './dialog.js';
import { h } from './dom.js';
import { layerSelect, openSearch, searchable, searchField } from './search-window.js';

const FRAME = { title: '空間検索', key: 'placeSearch', size: [420, 430] }, FARTHEST = 100000;      // 入れられる距離 m
const last = { relation: 'meets', reach: 10 };                       // 前に使った関係と距離

export function searchPlaces(app) {
  const { project, selection } = app, layers = searchable(project);
  const chosen = selection.layer && { data: selection.layer.data, features: [...selection.features] };         // 開いたときに選ばれていた地物（このあと選び直しても、基準は変えない）
  const active = layers.includes(project.selected) ? project.selected : layers[0], otherThan = (layer) => layers.find((other) => other !== layer && other.shown) ?? layers.find((other) => other !== layer) ?? layer;
  const target = layerSelect(layers, chosen && active === selection.layer ? otherThan(active) : active), base = layerSelect(layers, chosen ? selection.layer : otherThan(active));         // 選ばれている地物があれば、それを基準にする
  const relation = h('select', {}, Object.entries(RELATIONS).map(([id, { label }]) => option(id, label, id === last.relation)));
  const reach = h('input', { type: 'text', inputMode: 'decimal', autocomplete: 'off', value: last.reach }), reachRow = searchField('距離（m）', reach);
  const only = h('input', { type: 'checkbox', checked: true }), onlyRow = h('label.check', {}, only, chosen && `選択した地物だけ（${num(chosen.features.length)} 件）`);

  /** 選んだレイヤに合わせて、使えない関係を選べなくする */
  const sync = () => {
    const kinds = { target: target.layer.geometry, base: base.layer.geometry };
    for (const each of relation.options) {
      const { label, needs } = RELATIONS[each.value];
      each.disabled = !!needs && kinds[needs] !== 'polygon';
      each.textContent = each.disabled ? `${label}（${needs === 'base' ? '基準のレイヤ' : '入力レイヤ'}が面のとき）` : label;
    }
    if (relation.selectedOptions[0].disabled) relation.value = 'meets';
    reachRow.hidden = relation.value !== 'near';
    onlyRow.hidden = chosen?.data !== base.layer.data;
  };
  for (const input of [target.input, base.input, relation]) input.addEventListener('input', sync);

  const start = () => {
    const distance = Number(reach.value.normalize('NFKC').replace(/[,\s]/g, '') || NaN), isNear = relation.value === 'near';
    if (isNear && !(distance >= 0 && distance <= FARTHEST)) throw new Problem(`距離は、0〜${num(FARTHEST)} の数字で入れてください。`);
    Object.assign(last, { relation: relation.value, ...(isNear && { reach: distance }) });
    return relationTo(!onlyRow.hidden && only.checked ? chosen.features : base.layer.features, { geometry: target.layer.geometry, baseGeometry: base.layer.geometry, relation: relation.value, reach: distance });
  };
  sync();
  openSearch({ ...FRAME, read: () => ({ layer: target.layer, start }), nodes: [
    searchField('入力レイヤ', target.input, 'この中から、条件に合う地物を選びます。'),
    searchField('空間関係', relation, '交差する：少しでも重なるか、触れているもの。', '中に含まれる：基準の面の中に、すっぽり入っているもの（縁に触れていてもよい）。', '中に含む：基準の地物を、すっぽり含む面。', '一定の距離以内：一番近い所どうしが、決めた距離より近いもの（水平距離）。'),
    reachRow,
    searchField('基準のレイヤ', base.input, '基準の地物のどれか1つと、その関係にあるものを選びます。', '入力レイヤと同じレイヤにすると、同じレイヤの、ほかの地物との関係を調べます（となり合う小班を探すなど）。'),
    onlyRow,
  ] }, app);
}
