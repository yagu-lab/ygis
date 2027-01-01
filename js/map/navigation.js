/**
 * 地図の上のマウス・タッチ・キー操作。
 *  2D：左ドラッグ（または右・中ドラッグ）で移動、ホイールで拡大・縮小
 *  3D：左ドラッグで回転・傾き、右・中ドラッグ（または Shift＋左ドラッグ）で移動、ホイールで拡大・縮小
 *  タッチ：1本指はマウスの左ドラッグと同じ、2本指で移動・拡大・縮小（3D ではひねって回転）
 *  onCursor(点) … カーソルが動いた（{px, py}）・地図の外に出た（null）
 *  tool() … いまの道具（js/tools/）。クリックや、つかんで動かす操作を渡す：
 *   click(点, 出来事)・double(点)・menu(点：右クリック)・move(点か null, 出来事)・grab(点)（つかむものがあれば true）→ drag(点, 出来事) → drop(終えたか, 出来事)・cursor（カーソルの形）
 */
const TURN = 0.0055;                 // 1px あたりの回転（ラジアン）
const WHEEL = 0.0022, LINE_PX = 18;
const CLICK_PX = 4;                  // 押してから離すまでの動きがこれ以下なら、クリックとみなす
const MENU_MS = 400;                 // 右ボタンを離してから、ブラウザのメニューが開こうとするまでの時間の上限
const PAN_KEYS = { ArrowLeft: [-0.2, 0], ArrowRight: [0.2, 0], ArrowUp: [0, 0.2], ArrowDown: [0, -0.2] };

/** 右クリックで開いた小窓の上に、ブラウザのメニューが重ならないようにする（Windows では、右ボタンを離したあとに、いま一番上にあるものへ、メニューの知らせが届く） */
function keepMenuShut() {
  const stop = (ev) => ev.preventDefault();
  window.addEventListener('contextmenu', stop, { capture: true, once: true });
  setTimeout(() => window.removeEventListener('contextmenu', stop, { capture: true }), MENU_MS);
}

export function attachNavigation(view, { onCursor, tool }) {
  const { canvas } = view;
  const pointers = new Map();        // 押している指・ボタン
  let grab = null;                   // 移動でつかんだ地点
  let turning = false;
  let pinch = null;
  let press = null;                  // クリックかどうかを見分けるための、押した位置とボタン { px, py, button }
  let held = null;                   // つかんだものを動かしている道具（なければ null）

  const locate = (ev) => {
    const box = canvas.getBoundingClientRect();
    return { px: ev.clientX - box.left, py: ev.clientY - box.top };
  };
  const pinchState = () => {
    const [a, b] = [...pointers.values()];
    return {
      px: (a.px + b.px) / 2, py: (a.py + b.py) / 2,
      gap: Math.hypot(a.px - b.px, a.py - b.py), angle: Math.atan2(b.py - a.py, b.px - a.px),
    };
  };
  const setCursor = () => {
    canvas.style.cursor = !pointers.size || press || held ? tool().cursor : turning ? 'move' : 'grabbing';
  };

  canvas.tabIndex = 0;
  canvas.style.touchAction = 'none';
  canvas.addEventListener('contextmenu', (ev) => ev.preventDefault());

  canvas.addEventListener('pointerdown', (ev) => {
    if (view.moving) return;
    canvas.setPointerCapture(ev.pointerId);
    canvas.focus({ preventScroll: true });
    const now = locate(ev);
    pointers.set(ev.pointerId, now);
    press = pointers.size === 1 && ev.button !== 1 ? { ...now, button: ev.button } : null;
    if (held && pointers.size > 1) { held.drop(false); held = null; }        // 2本目の指が触れたら、つかむのをやめて地図の操作にする
    if (press && ev.button === 0 && !(ev.shiftKey && view.is3d) && tool().grab?.(now)) {
      held = tool();
      setCursor();
      return;
    }
    if (pointers.size === 2) {
      pinch = pinchState();
      grab = view.grab(pinch.px, pinch.py);
      turning = false;
    } else if (pointers.size === 1) {
      turning = view.is3d && ev.button === 0 && !ev.shiftKey;
      grab = turning ? null : view.grab(now.px, now.py);
    }
    setCursor();
  });

  canvas.addEventListener('pointermove', (ev) => {
    if (ev.pointerType !== 'touch' && !ev.buttons) release(ev);         // 離した知らせが届かないまま、ボタンを押さずに動いているとき（取り消しとして扱う）
    const now = locate(ev), last = pointers.get(ev.pointerId);
    onCursor(now);
    if (!last) tool().move?.(now, ev);
    if (!last || view.moving) return;
    if (press) {
      if (Math.hypot(now.px - press.px, now.py - press.py) <= CLICK_PX) return;
      press = null;
      setCursor();
    }
    pointers.set(ev.pointerId, now);
    if (held) {
      held.drag(now, ev);
    } else if (pointers.size === 2 && pinch) {
      const next = pinchState();
      view.dragTo(grab, next.px, next.py);
      view.zoomAt(next.px, next.py, pinch.gap / Math.max(next.gap, 1));
      if (view.is3d) view.rotateBy(Math.atan2(Math.sin(pinch.angle - next.angle), Math.cos(pinch.angle - next.angle)), 0);
      pinch = next;
      grab = view.grab(next.px, next.py);
    } else if (turning) {
      view.rotateBy((now.px - last.px) * TURN, (last.py - now.py) * TURN);
    } else if (grab) {
      view.dragTo(grab, now.px, now.py);
    }
  });

  const release = (ev) => {
    if (!pointers.delete(ev.pointerId)) return;
    const up = ev.type === 'pointerup';
    if (canvas.hasPointerCapture(ev.pointerId)) canvas.releasePointerCapture(ev.pointerId);        // つかんだままだと、ほかのボタンが押せなくなる
    held?.drop(up && !press, ev);           // 動かさずに離したら、つかむ前のまま
    held = null;
    if (press && up) {
      if (press.button === 2) { keepMenuShut(); tool().menu?.(press); } else tool().click?.(press, ev);
    }
    press = null;
    pinch = null;
    grab = null;
    turning = false;
    setCursor();
  };
  canvas.addEventListener('pointerup', release);
  canvas.addEventListener('pointercancel', release);
  canvas.addEventListener('pointerleave', (ev) => { onCursor(null); tool().move?.(null, ev); });
  canvas.addEventListener('dblclick', (ev) => tool().double?.(locate(ev)));

  canvas.addEventListener('wheel', (ev) => {
    ev.preventDefault();
    if (view.moving) return;
    const { px, py } = locate(ev);
    const delta = ev.deltaY * (ev.deltaMode ? LINE_PX : 1) * (ev.ctrlKey ? 5 : 1);   // ctrlKey はトラックパッドのつまむ操作
    view.zoomAt(px, py, Math.exp(Math.max(-1, Math.min(1, delta * WHEEL))));
  }, { passive: false });

  setCursor();

  canvas.addEventListener('keydown', (ev) => {
    const move = PAN_KEYS[ev.key];
    if (!move || view.moving || ev.ctrlKey || ev.metaKey || ev.altKey) return;
    ev.preventDefault();
    if (ev.shiftKey && view.is3d) view.rotateBy(move[0] * 0.5, move[1] * 0.5);
    else view.panBy(...move);
  });
  return {
    /** 道具が変わったときに呼ぶ。前の道具でつかんでいたものは、放す（後片づけは、道具の stop が行う） */
    refresh() {
      if (held !== tool()) held = null;
      setCursor();
    },
  };
}
