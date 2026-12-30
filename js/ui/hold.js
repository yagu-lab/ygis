/**
 * 「つかんで動かす」操作の共通部分：パネル・窓・境目・ツールバーのつまみ・一覧の並べ替え。
 *  マウスのボタンを離した知らせは、届かないことがある（ほかのアプリに切り替わった、右クリックのメニューが出た、つかんだ部品が作り直された、など）。
 *  つかんだままの状態が残って画面が固まらないよう、終わりの合図をここでまとめて見張り、どんな終わり方でも、必ず後始末（done）を呼ぶ。
 */
const root = document.documentElement;
let letGo = null;                      // いまつかんでいるものを放す関数（同時につかめるのは1つだけ）

/** つかむ操作か（Mac の Ctrl＋クリックは、右クリックなので除く） */
export const isGrab = (ev) => !ev.button && !ev.ctrlKey;

/**
 * start：つかんだときの出来事（pointerdown）、slack：これだけ動かしたら移動を始める px（それまでは、ただのクリック）、
 * begin()：移動を始めるとき、move(出来事)：動くたび、done(置いたか)：終わったとき（Esc などで取り消したら false）。begin を呼ばなかったとき（クリック）は、done も呼ばない
 * → 取り消す関数
 */
export function hold(start, { slack = 0, begin, move, done }) {
  letGo?.();
  const { pointerId, pointerType, clientX, clientY } = start, { cursor } = getComputedStyle(start.target), watch = new AbortController();
  let moving = false;
  const end = (placed) => {
    if (watch.signal.aborted) return;
    watch.abort();
    letGo = null;
    if (!moving) return;
    root.style.cursor = '';
    if (root.hasPointerCapture(pointerId)) root.releasePointerCapture(pointerId);
    done?.(placed);
  };
  const cancel = () => end(false), isOwn = (ev) => ev.pointerId === pointerId;
  const on = (type, run) => window.addEventListener(type, run, { capture: true, signal: watch.signal });

  on('pointermove', (ev) => {
    if (!isOwn(ev)) return;
    if (pointerType !== 'touch' && !(ev.buttons & 1)) { cancel(); return; }             // 離した知らせが届かないまま、ボタンを押さずに動いている
    if (!moving && Math.hypot(ev.clientX - clientX, ev.clientY - clientY) < slack) return;
    try {
      if (!moving) {
        root.setPointerCapture(pointerId);         // つかんだ部品が作り直されても、動きを受け取り続ける
        moving = true;
        root.style.cursor = cursor;
        begin?.();
      }
      move(ev);
    } catch (error) {
      cancel();
      throw error;
    }
  });
  on('pointerup', (ev) => { if (isOwn(ev)) end(true); });
  on('pointercancel', (ev) => { if (isOwn(ev)) cancel(); });
  on('lostpointercapture', (ev) => { if (ev.target === root) cancel(); });
  on('blur', (ev) => { if (ev.target === window) cancel(); });
  on('visibilitychange', cancel);
  on('keydown', (ev) => {
    if (ev.key !== 'Escape' || !moving) return;
    ev.preventDefault();
    ev.stopPropagation();
    cancel();
  });
  on('contextmenu', (ev) => {
    if (!moving) { cancel(); return; }
    ev.preventDefault();
    ev.stopPropagation();
  });
  letGo = cancel;
  return cancel;
}
