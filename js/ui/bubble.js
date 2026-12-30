/** 小さな吹き出し：押したボタンのそばに出す。もう一度押すか、外を押すか、Esc で閉じる */
import { h } from './dom.js';

const GAP = 6, EDGE = 8;               // ボタンとの間・画面の端との間 px
const AGAIN_MS = 200;                  // 開いている間にボタンを押すと、ブラウザが先に閉じる。その同じ押し方で開き直さないよう、これだけ待つ
const opened = new WeakMap();          // ボタン → 開いている吹き出し

/** button のそばに、children の入った吹き出しを開く（開いていれば閉じる） → 閉じる関数 */
export function openBubble(button, selector, props, ...children) {
  if (opened.has(button)) { opened.get(button).hidePopover(); return null; }
  const bubble = h(selector, { popover: 'auto', ...props }, ...children);
  bubble.classList.add('bubble');
  /** Esc は、吹き出しを閉じるだけにする（後ろの画面で、選んでいるものが外れたりしないように） */
  const onEscape = (ev) => {
    if (ev.key !== 'Escape') return;
    ev.preventDefault();
    ev.stopPropagation();
    bubble.hidePopover();
  };
  window.addEventListener('keydown', onEscape, true);
  bubble.addEventListener('toggle', (ev) => {
    if (ev.newState !== 'closed') return;
    window.removeEventListener('keydown', onEscape, true);
    bubble.remove();
    setTimeout(() => opened.delete(button), AGAIN_MS);
  });
  (button.closest('dialog') ?? document.body).append(bubble);
  opened.set(button, bubble);
  bubble.showPopover({ source: button });
  const { left, bottom, top } = button.getBoundingClientRect(), { offsetWidth: width, offsetHeight: height } = bubble;
  bubble.style.left = `${Math.max(EDGE, Math.min(left - EDGE, innerWidth - width - EDGE))}px`;
  bubble.style.top = `${bottom + GAP + height > innerHeight - EDGE ? Math.max(EDGE, top - GAP - height) : bottom + GAP}px`;
  return () => bubble.hidePopover();
}
