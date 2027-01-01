/** 窓の枠：端や角のドラッグで大きさを変えるつまみと、題のドラッグで動かせる小窓 */
import { clamp } from '../core/format.js';
import { getSetting, setSetting } from '../core/settings.js';
import { h } from './dom.js';
import { hold, isGrab } from './hold.js';

const GRIP = 80;                       // 小窓を画面の外へ動かしても、題をこれだけは残す px
const SIDES = ['n', 's', 'e', 'w', 'ne', 'nw', 'se', 'sw'];

/** 大きさを変えるつまみ（四辺と四隅）。least：小さくできる限度 [幅, 高さ]、read()：いまの { x, y, w, h }、write(同じ形)：動くたび、done()：終わったとき */
export const resizeHandles = ([narrowest, lowest], { read, write, done }) => SIDES.map((side) => h(`span.float-handle.float-${side}`, { onpointerdown: (start) => {
  if (!isGrab(start)) return;
  start.preventDefault();
  start.stopPropagation();
  const { x, y, w, h: tall } = read();
  hold(start, { done, move: (ev) => {
    const dx = ev.clientX - start.clientX, dy = ev.clientY - start.clientY, box = { x, y, w, h: tall };
    if (side.includes('e')) box.w = clamp(w + dx, narrowest, innerWidth - x);
    if (side.includes('s')) box.h = clamp(tall + dy, lowest, innerHeight - y);
    if (side.includes('w')) { box.w = clamp(w - dx, narrowest, x + w); box.x = x + w - box.w; }
    if (side.includes('n')) { box.h = clamp(tall - dy, lowest, y + tall); box.y = y + tall - box.h; }
    write(box);
  } });
} }));

/** 窓を、画面からはみ出さないように置く */
export function placeWindow(node, { x, y, w, h: tall }) {
  const width = Math.min(w, innerWidth), height = Math.min(tall, innerHeight);
  Object.assign(node.style, { left: `${clamp(x, 0, innerWidth - width)}px`, top: `${clamp(y, 0, innerHeight - height)}px`, width: `${width}px`, height: `${height}px` });
}

/** 題（bar）のドラッグで、窓を動かす。read()：いまの { x, y, … }、write(同じ形)：動くたび、done()：終わったとき */
const dragBar = (bar, { read, write, done }) => bar.addEventListener('pointerdown', (start) => {
  if (!isGrab(start)) return;
  const from = read();
  hold(start, { slack: 3, done, move: (ev) => write({ ...from, x: from.x + ev.clientX - start.clientX, y: from.y + ev.clientY - start.clientY }) });
});

/** 小窓（dialog）を、題（bar）のドラッグで動かせるようにする。初めは、いつも画面の中央（位置は覚えない）。題のダブルクリックで、中央に戻る */
export function makeMovable(dialog, bar) {
  let at = null;                         // 動かしたあとの、左上の位置
  const show = () => { dialog.style.cssText = at ? `margin: 0; inset: ${clamp(at.y, 0, innerHeight - bar.offsetHeight)}px auto auto ${clamp(at.x, GRIP - dialog.offsetWidth, innerWidth - GRIP)}px` : ''; };
  const place = (next) => { at = next; show(); };
  dragBar(bar, { read: () => { const { x, y } = dialog.getBoundingClientRect(); return { x, y }; }, write: place });
  bar.addEventListener('dblclick', () => place(null));
  window.addEventListener('resize', show);
  dialog.addEventListener('close', () => window.removeEventListener('resize', show));
}

/**
 * 小窓（dialog）を、題（bar）のドラッグで動かし、端や角のドラッグで大きさを変えられるようにする。題のダブルクリックで、初めの大きさと位置に戻る。
 * key：大きさと位置を覚えておく名前、size：初めの [幅, 高さ]、least：小さくできる限度 [幅, 高さ]、atRight：初めは、画面の右に寄せて置くか（地図の真ん中が隠れないように。ふつうは中央）
 */
export function makeWindow(dialog, bar, { key, size: [width, height], least, atRight = false }) {
  let box = getSetting(key, null);
  const first = () => {
    const w = Math.min(width, innerWidth - 24), tall = Math.min(height, innerHeight - 24);
    return { x: atRight ? innerWidth - w - 12 : Math.round((innerWidth - w) / 2), y: Math.round((innerHeight - tall) / 2), w, h: tall };
  };
  const show = () => placeWindow(dialog, box ?? first());
  const read = () => { const { left: x, top: y, width: w, height: tall } = dialog.getBoundingClientRect(); return { x, y, w, h: tall }; };
  const write = (next) => { box = next; show(); }, done = () => { box = read(); setSetting(key, box); };
  dragBar(bar, { read, write, done });
  bar.addEventListener('dblclick', () => { box = null; setSetting(key, null); show(); });
  dialog.append(...resizeHandles(least, { read, write, done }));
  window.addEventListener('resize', show);
  dialog.addEventListener('close', () => window.removeEventListener('resize', show));
  show();
}
