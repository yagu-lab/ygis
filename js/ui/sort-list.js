/**
 * 並べ替えられる一覧：カテゴリの色・印刷レイアウトのパーツ・凡例のレイヤで、共通に使う。
 *  行をドラッグするか、行を選んで moveBy で並べ替える。並びそのものは持たず、新しい並びを onMove で知らせる（受け取った側が中身を変えて、show で見せ直す）。
 */
import { clamp } from '../core/format.js';
import { h } from './dom.js';
import { hold, isGrab } from './hold.js';

const DRAG_PX = 4;                     // これだけ動かしたら、並べ替えを始める
const EDGE_PX = 22;                    // 一覧の端からこの幅に入ったら、その向きへ送る（端から遠いほど速く）
const FASTEST = 20;                    // 送る速さの上限 px（1コマあたり）

/**
 * selector：一覧の要素、label：何の一覧か、onMove(新しい並びの key の一覧, 動かした key)、onChoose(key)：行を選んだとき
 * → { node, show(行の一覧), choose(key), moveBy(いくつ動かすか), canMove(同), get chosen }
 * 行 = { key, cells: [部品…], title, fixed（動かせない行。一覧の最後にだけ置ける） }
 */
export function sortList(selector, label, { onMove, onChoose = () => {} }) {
  const list = h(selector, { role: 'listbox', 'aria-label': label, tabIndex: 0 });
  list.classList.add('sort-list');
  let rows = [], movable = 0, chosen, letGo = null;       // movable：動かせる行の数、chosen：選んでいる行の key（なければ undefined）

  const indexOf = (key) => rows.findIndex((row) => row.key === key);
  const reveal = () => rows[indexOf(chosen)]?.node.scrollIntoView({ block: 'nearest' });
  const mark = (key) => {
    chosen = key;
    rows.forEach((row) => row.node.setAttribute('aria-selected', String(row.key === key)));
  };
  const choose = (key) => {
    mark(key);
    onChoose(key);
  };
  /** 選んでいる行を、at 番目に入れる（at は、動かす前の並びでの、行と行の間の番号） */
  const moveTo = (at) => {
    const from = indexOf(chosen), keys = rows.slice(0, movable).map(({ key }) => key);
    if (from < 0 || at === from || at === from + 1) return;
    keys.splice(at > from ? at - 1 : at, 0, ...keys.splice(from, 1));
    onMove(keys, chosen);
    reveal();
  };

  const drag = (key, start) => {
    choose(key);
    const line = h('li.drop-line', { role: 'presentation' });
    let node = null, at = null, y = start.clientY, frame = 0;
    const follow = () => {
      const { top, bottom } = list.getBoundingClientRect(), over = Math.min(0, y - top - EDGE_PX) + Math.max(0, y - bottom + EDGE_PX);
      list.scrollTop += clamp(over / 3, -FASTEST, FASTEST);
      at = rows.slice(0, movable).filter((row) => { const box = row.node.getBoundingClientRect(); return y > box.top + box.height / 2; }).length;
      const next = rows[at]?.node ?? null;
      if (line.parentNode !== list || line.nextSibling !== next) list.insertBefore(line, next);
      frame = requestAnimationFrame(follow);
    };
    letGo = hold(start, { slack: DRAG_PX, move: (ev) => { y = ev.clientY; },
      begin() {
        ({ node } = rows[indexOf(key)]);
        node.classList.add('dragged');
        follow();
      },
      done(placed) {
        cancelAnimationFrame(frame);
        line.remove();
        node.classList.remove('dragged');
        if (placed) moveTo(at);
      } });
  };

  list.addEventListener('keydown', (ev) => {
    const step = { ArrowUp: -1, ArrowDown: 1 }[ev.key];
    if (!step || ev.target !== list || !movable) return;
    ev.preventDefault();
    ev.stopPropagation();
    choose(rows[clamp(indexOf(chosen) + step, 0, movable - 1)].key);
    reveal();
  });

  const canMove = (step) => { const at = indexOf(chosen); return at >= 0 && at < movable && at + step >= 0 && at + step < movable; };
  return {
    node: list,
    get chosen() { return chosen; },
    show(next) {
      letGo?.();
      movable = next.filter(({ fixed }) => !fixed).length;
      rows = next.map(({ key, cells, title = '', fixed = false }) => {
        const grip = h('span.sort-grip', { title: fixed ? '' : 'ドラッグで並べ替え' }), node = h(fixed ? 'li.fixed' : 'li', { role: 'option', title }, grip, cells);
        node.addEventListener('pointerdown', (ev) => {
          if (fixed || !isGrab(ev) || ev.target.closest('button, input')) return;
          if (ev.pointerType !== 'touch' || ev.target === grip) drag(key, ev); else choose(key);       // 指では、つまみ以外は一覧を送る操作
        });
        return { key, node };
      });
      list.replaceChildren(...rows.map(({ node }) => node));
      mark(chosen);
    },
    choose: mark,
    canMove,
    /** 選んでいる行を、step だけ下（負なら上）へ動かす */
    moveBy(step) { if (canMove(step)) moveTo(indexOf(chosen) + (step > 0 ? step + 1 : step)); },
  };
}
