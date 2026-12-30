/** 凡例：いまの塗り方に合わせて、色の帯か、階級・カテゴリの一覧を作る（レイヤパネルのほか、印刷などでも、同じものを使えるように分けてある） */
import { num, unitAfter } from '../core/format.js';
import { categoryLabel } from '../layers/categories.js';
import { colorsOf, widthOf } from '../layers/vector-layer.js';
import { classLabels, decimalsOf, FOREST_BACKGROUND, rampBackground } from '../map/color-ramps.js';
import { h } from './dom.js';

const band = (background, high, low, ...notes) => h('div.legend', {}, h('div.legend-bar', { style: `background: ${background}` }), h('div.legend-labels', {}, h('span', {}, high), h('span', {}, low)),
  notes.length ? h('div.legend-notes', {}, notes.map((note) => h('span', {}, note))) : null);

/** 高さのラスタ */
export function rasterLegend({ style, kind, stats }) {
  const amount = (value) => `${num(value, decimalsOf(style))}${unitAfter(style.unit)}${kind === 'dcm' ? '（樹高）' : ''}`;
  if (style.stands) return band(FOREST_BACKGROUND, amount(Math.max(5, Math.ceil(stats.high))), amount(0), '左：天然林', '右：人工林');
  if (style.mode === 'shade') return band('linear-gradient(to top, #333, #fff)', '日なた', '日かげ');
  if (!style.classed) return band(rampBackground(style, 'to top'), amount(style.max), amount(style.min));
  const labels = classLabels(style);
  return h('ul.legend-classes', {}, style.classes.colors.map((color, k) => h('li', {}, h('span.legend-color', { style: `background: ${color}` }), labels[k])));
}

/** 点・線・面：カテゴリか階級ごとに、地図と同じ見た目の小さな印と、値（単一色なら null） */
export function vectorLegend(layer) {
  const { categories, geometry, style: { fill, fillOpacity, count } } = layer;
  return categories && h('ul.legend-classes', {}, categories.map((category) => {
    const { line, fill: inside } = colorsOf(layer, category), tint = fill ? `color-mix(in srgb, ${inside} ${fillOpacity * 100}%, transparent)` : 'transparent', name = categoryLabel(category), width = widthOf(layer, category);
    const look = geometry === 'line' ? `background: ${line}; height: ${Math.min(Math.max(width, 2), 8)}px` : `background: ${tint}; border: ${Math.min(width, 3)}px solid ${line}`;
    return h('li', { title: name }, h(`span.legend-mark.${geometry}`, { style: look }), h('span.legend-name', {}, count ? `${name} [${num(category.features.length)}]` : name));
  }));
}
