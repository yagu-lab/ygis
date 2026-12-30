/**
 * カテゴリ色の一覧：1行に、つまみ・色・値・数。
 *  行をドラッグするか、行を選んで「↑ 上へ」「↓ 下へ」で並べ替える（sort-list.js）。並びは、レイヤパネルの凡例（vectorLegend）と同じ（どちらも layer.categories の順）。
 */
import { num } from '../core/format.js';
import { categoryLabel, inNaturalOrder } from '../layers/categories.js';
import { colorField } from './color-field.js';
import { h } from './dom.js';
import { button } from './form-parts.js';
import { sortList } from './sort-list.js';

/** set(変更)：レイヤの見た目を変える → { node, sync(カテゴリの一覧)：いまの並びと色を示す } */
export function categoryList(layer, set) {
  const { style } = layer;
  let colors = [], shown = null;
  const list = sortList('ul.category-list', 'カテゴリ', {
    /** 一覧に出ていない値（いまは地物のないもの）の色も、後ろに残しておく */
    onMove(values) {
      const known = new Map(style.categories.map((item) => [item.value, item]));
      set({ categories: [...values.map((value) => known.get(value)), ...style.categories.filter(({ value }) => !values.includes(value))] });
    },
    onChoose: () => showButtons(),
  });
  const up = button('↑ 上へ', () => list.moveBy(-1)), down = button('↓ 下へ', () => list.moveBy(1));
  const sorted = button('値の順', () => set({ categories: inNaturalOrder(style.categories) }));
  const showButtons = () => {
    up.disabled = !list.canMove(-1);
    down.disabled = !list.canMove(1);
  };

  const build = (categories) => {
    colors = categories.map((category) => {
      const { value } = category;
      return colorField(`${categoryLabel(category)} の色`, (picked) => set({ categories: style.categories.map((item) => (item.value === value ? { ...item, color: picked } : item)) }), { disabled: value === null });
    });
    list.show(categories.map((category, k) => {
      const { value, features } = category, label = categoryLabel(category);
      return { key: value, fixed: value === null, title: category.label ? `${label}\n値：${categoryLabel({ value })}` : label, cells: [colors[k].node, h('span.sort-name', {}, label), h('span.small', {}, num(features.length))] };
    }));
    showButtons();
  };

  const node = h('div.category-box', {}, h('div.buttons', {}, up, down, sorted), list.node);
  return { node, sync(categories) {
    const key = JSON.stringify(categories.map(({ value, label, features }) => [value, label, features.length]));
    if (key !== shown) build(categories);              // 選んでいる途中の欄が消えないよう、値か数か並びが変わったときだけ作り直す
    shown = key;
    colors.forEach((color, k) => color.show(categories[k].color));
    sorted.disabled = inNaturalOrder(style.categories).every((item, k) => item === style.categories[k]);
  } };
}
