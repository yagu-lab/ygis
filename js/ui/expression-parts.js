/** 式の欄に、部品（計測値・フィールドの名前・よく使う形）を差し込むメニュー。フィールド計算と属性検索で使う */
import { MEASURES } from '../analysis/expression.js';
import { h } from './dom.js';
import { opensMenu } from './menu.js';

const PLAIN = /^(?!(?:and|or|not|in|is|like|ilike|null|true|false)$)[\p{L}_][\p{L}\p{N}_]*$/iu;

/** 式に書くフィールドの名前（記号の入ったものや、式の言葉と同じものは " " で囲む） */
export const nameInFormula = (name) => (PLAIN.test(name) ? name : `"${name.replaceAll('"', '""')}"`);

/** 部品のボタン「ε ▾」。input：式の欄、layerOf() → いまのレイヤ、samples：よく使う形 [[説明, 式]…]、more(差し込む関数)：ほかに並べるもの */
export function partsButton(input, layerOf, samples, more = () => []) {
  const insert = (text) => {
    input.setRangeText(text, input.selectionStart, input.selectionEnd, 'end');
    input.focus();
    input.dispatchEvent(new Event('input', { bubbles: true }));
  };
  return opensMenu(h('button', { type: 'button', title: '式の部品' }, 'ε ▾'), () => [
    { heading: '計測値' }, ...MEASURES[layerOf().geometry].map(([name, hint]) => ({ label: `$${name}　${hint}`, run: () => insert(`$${name}`) })), { label: '$id　番号（1から）', run: () => insert('$id') },
    null, { label: 'フィールドの値', items: () => layerOf().fields.map(({ name }) => ({ label: name, run: () => insert(nameInFormula(name)) })) }, ...more(insert),
    { label: 'よく使う形', items: () => samples.map(([label, text]) => ({ label: `${label}　${text}`, run: () => insert(text) })) },
  ]);
}
