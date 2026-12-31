/**
 * 地図の道具（選択・地物情報・描く・頂点の編集・計測）の切り替え。いつも1つだけが働く。
 *  道具が持つもの（どれも省ける）：
 *   hint（ステータスバーの案内）・cursor（カーソルの形）・start()・stop()・escape()（途中のものを取り消したら true）・key(出来事)（使ったら true）
 *   地図の操作：click・double・menu・move・grab・drag・drop（js/map/navigation.js）
 *   band（範囲を囲む枠。rubber-band.js。あれば、ステータスバーの案内が変わる）
 *   card() → 地図の上の小窓に出す内容 { title, rows: [[名前, 値]], grid（見出しの付いた表。[[見出し…], [名前, 値…]…]）, note, buttons: [{ label, run, primary, disabled }], modes: { items: [[値, 文字]], value, pick(値) } }（grid・note・modes は省ける。なければ null）
 *  'change'：道具が変わった、'card'：小窓の内容が変わった
 */
import { Emitter } from '../core/emitter.js';

const SAME_PX = 4, DOUBLE_MS = 500;      // 前のクリックから、この幅と時間のうちのクリックは、ダブルクリックの2回目とみなす

/** ダブルクリックの2回目を、新しいクリックと数えないための見分け → 関数(画面の点)：2回目か（点を渡さずに呼ぶと、前のクリックを忘れる） */
export function repeatGuard() {
  let last = null;
  return (at) => {
    const before = last, time = performance.now();
    last = at ? { ...at, time } : null;
    return !!at && !!before && time - before.time < DOUBLE_MS && Math.hypot(at.px - before.px, at.py - before.py) <= SAME_PX;
  };
}

export class Tools extends Emitter {
  /** idle：ほかの道具を持っていないときの道具（手のひら） */
  constructor(idle) {
    super();
    this.idle = idle;
    this.current = idle;
  }

  /** 道具を持つ（null で、何も持たない状態に戻る） */
  use(tool) {
    const next = tool ?? this.idle;
    if (next === this.current) return;
    this.current.stop?.();
    this.current = next;
    next.start?.();
    this.emit('change');
    this.refresh();
  }

  toggle(tool) { this.use(this.current === tool ? null : tool); }
  isUsing(tool) { return this.current === tool; }
  refresh() { this.emit('card'); }

  /** キー操作を道具に渡す → 使ったか */
  key(ev) {
    if (ev.key !== 'Escape') return this.current.key?.(ev) ?? false;
    if (this.current.escape?.()) return true;
    if (this.current === this.idle) return false;
    this.use(null);
    return true;
  }
}
