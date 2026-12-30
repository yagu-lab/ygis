/** パネルの境目：ドラッグか矢印キーで大きさを変える。axis：'x' 左右に動く ／ 'y' 上下に動く、begin()：動かし始めに呼び、「始めからの動き px」を受け取る関数を返してもらう */
import { h } from './dom.js';
import { hold, isGrab } from './hold.js';

const KEY_PX = 16;

export function makeSplitter(axis, label, begin) {
  const bar = h(`div.splitter.${axis === 'x' ? 'vertical' : 'horizontal'}`, { role: 'separator', 'aria-orientation': axis === 'x' ? 'vertical' : 'horizontal', 'aria-label': label, tabIndex: 0 });
  const at = (ev) => (axis === 'x' ? ev.clientX : ev.clientY);
  bar.addEventListener('pointerdown', (ev) => {
    if (!isGrab(ev)) return;
    ev.preventDefault();
    const start = at(ev);
    let resize = null;
    hold(ev, { begin: () => { resize = begin(); }, move: (now) => resize(at(now) - start) });
  });
  bar.addEventListener('keydown', (ev) => {
    const step = (axis === 'x' ? { ArrowLeft: -KEY_PX, ArrowRight: KEY_PX } : { ArrowUp: -KEY_PX, ArrowDown: KEY_PX })[ev.key];
    if (!step) return;
    ev.preventDefault();
    begin()(step);
  });
  return bar;
}
