/** 色を選ぶ欄：色の四角を押すと、標準色の並びと「ほかの色」が出る。ラスタの階級・点線面・カテゴリ・ラベルの、どの色も、これで選ぶ */
import { openBubble } from './bubble.js';
import { h } from './dom.js';

/** 標準色（左から順に並べる） */
const STANDARD_COLORS = ['#000000', '#696969', '#ffffff', '#a6cee3', '#1f78b4', '#b2df8a', '#33a02c', '#fb9a99', '#e31a1c', '#fdbf6f', '#ff7f00'];

/** label：何の色か、onPick(色)：選んだとき → { node, show(色)：いまの色を示す } */
export function colorField(label, onPick, { disabled = false } = {}) {
  let color = '#000000';
  const chip = h('span');
  const node = h('button.color-button', { type: 'button', disabled, title: `${label}を選ぶ`, 'aria-label': label, onclick: () => {
    const other = h('input', { type: 'color', value: color, 'aria-label': 'ほかの色', oninput: () => onPick(other.value) });
    const close = openBubble(node, 'div.color-bubble', { role: 'group', 'aria-label': label },
      h('div.standard-colors', {}, STANDARD_COLORS.map((each) => h('button', { type: 'button', style: `background: ${each}`, title: each, 'aria-label': `標準色 ${each}`, 'aria-pressed': String(each === color), onclick: () => { onPick(each); close(); } }))),
      h('label.other-color', {}, 'ほかの色…', other));
  } }, chip);
  return { node, show(value) { color = value; chip.style.background = value; } };
}
