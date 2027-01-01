/** 見た目の設定欄（style-form.js・raster-form.js）などで共通に使う部品。updates：画面を今の設定にそろえる関数をためておく一覧 */
import { h } from './dom.js';
import { opensMenu } from './menu.js';

export const button = (label, run) => h('button', { type: 'button', onclick: run }, label);

/**
 * 「名前・スライダー・値」の1行。from（スタイルなど）の key の値を、scale 倍してスライダーに示す。
 * text：値の文字を作る関数（null なら値を出さず、両端に、押すと1目盛りずつ動く － と ＋ を付ける）
 */
export function slider(updates, from, set, [label, key, min, max, step, text, scale = 1], hint = null) {
  const change = () => set({ [key]: input.value / scale }), input = h('input', { type: 'range', min, max, step, 'aria-label': label, oninput: change });
  const nudge = (sign, move, name) => h('button.nudge', { type: 'button', 'aria-label': `${label}を${name}`, onclick: () => { move(); change(); } }, sign);
  const output = text ? h('output') : null;
  updates.push(() => {
    input.value = from[key] * scale;
    if (text) output.textContent = text(from[key]);
  });
  return h(text ? 'label.slider' : 'div.slider.nudged', { title: hint }, h('span', {}, label), ...(text ? [input, output] : [nudge('－', () => input.stepDown(), '小さくする'), input, nudge('＋', () => input.stepUp(), '大きくする')]));
}

/** 入力欄の右に置く ▾：押すと、候補がすべて並ぶ（ブラウザの候補の一覧と違い、入っている値で絞り込まれない）。items：メニューの中身（menu.js） */
export const choicesButton = (title, items) => opensMenu(h('button.choices', { type: 'button', title, 'aria-label': title }, '▾'), items);
/** 選ぶと、入力欄 input に値が入る ▾。choices = [[値, 文字]…]、type：入れたあとに起こす出来事 */
export const valuesButton = (input, name, choices, type = 'input') => choicesButton(`${name}の候補から選ぶ`, choices.map(([value, label]) => ({ label, run: () => {
  input.value = value;
  input.dispatchEvent(new Event(type, { bubbles: true }));
} })));

export const percent = (value) => `${Math.round(value * 100)}%`;
export const runAll = (updates) => () => updates.forEach((update) => update());
