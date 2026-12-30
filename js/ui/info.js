/** ℹ️ のボタン：画面には短い言葉だけを置き、くわしい説明は、押したときに小さな吹き出しで出す */
import { openBubble } from './bubble.js';
import { h } from './dom.js';

/** title：説明の題、body：段落の文字か、部品（いくつでも） → ボタン。題や見出しの後ろに置く */
export function info(title, ...body) {
  const button = h('button.info-button', { type: 'button', title: `${title}（説明を開く）`, 'aria-label': `${title}の説明`, onclick: (ev) => {
    ev.preventDefault();                                       // 入力欄の名前（label）の中に置いても、入力欄が反応しないように
    ev.stopPropagation();
    openBubble(button, 'div.info-bubble', { role: 'note' }, h('h3', {}, title), body.map((part) => (typeof part === 'string' ? h('p', {}, part) : part)));
  } }, 'i');
  return button;
}
