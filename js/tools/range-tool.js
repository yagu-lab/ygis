/**
 * 書き出す範囲を決める道具（GeoPDF）：ドラッグで四角く囲み、四隅・辺・真ん中の ✥ をつかんで直す。
 *  範囲は、地図の座標で持つ。囲んだあとに地図を動かしたり拡大したりしても変わらず、枠のほかの所のドラッグは、いつもどおり地図の移動になる。
 *  保存する縮尺は、そのときの画面の縮尺。紙の大きさと細かさは、それで決まる。
 */
import { num } from '../core/format.js';
import { sheetOf } from '../map/paper.js';
import { h } from '../ui/dom.js';
import { icon } from '../ui/icons.js';
import { RubberBand } from './rubber-band.js';

const LEAST_PX = 12;                   // 囲んだとみなす、四角の1辺の長さ
const CORNER_PX = 14, SIDE_PX = 8;     // 四隅と真ん中・辺をつかめる範囲
const OUTSIDE = 60;                    // 枠が画面からはみ出しているとき、画面の外へ描く長さ px
const PHONE_DOTS = 1.9e8;              // これより点の数が多いと、スマートフォンでは開けないことがある（「オフライン山図」の取説の目安。1:1,000 で約100ha）
const MOST_DOTS = 6e8, MOST_SIDE = 70000;      // 1枚の PDF にできる、点の数と、1辺の点の数の上限（PDF のページは、1辺 14,400 ポイントまで）
const GRIPS = [-1, 0, 1].flatMap((down) => [-1, 0, 1].map((right) => [right, down]));      // つかむ所：[左 -1・右 1, 上 -1・下 1]。[0, 0] は真ん中（全体を動かす）
const cursorOf = ([right, down]) => (right && down ? (right === down ? 'nwse-resize' : 'nesw-resize') : right ? 'ew-resize' : down ? 'ns-resize' : 'move');

/** 点の数が収まる、切りのよい縮尺（1・2.5・5 の付くもの） */
function roomyScale({ width, height, scale }) {
  const least = scale * Math.max(Math.sqrt(width * height / PHONE_DOTS), Math.max(width, height) / MOST_SIDE), unit = 10 ** Math.floor(Math.log10(least));
  return [1, 2.5, 5, 10].map((k) => k * unit).find((value) => value >= least);
}

export class RangeTool {
  hint = 'ドラッグで囲む：書き出す範囲を決める　四隅や辺をドラッグ：直す　Enter：保存　Esc：囲み直す・終わる　';
  #extent = null;                      // 決めた範囲 [西, 南, 東, 北]
  #node = null;                        // その枠
  #held = null;                        // つかんでいる所 { grip（GRIPS のどれか）, from（つかんだ地点）, extent（つかむ前の範囲） }
  #over = null;                        // カーソルの下の、つかめる所
  #saving = false;
  #stopWatching = () => {};

  /** context = { view, tools }、onSave(範囲)：保存する関数（→ 保存できたか） */
  constructor({ view, tools }, onSave) { Object.assign(this, { view, tools, onSave, band: new RubberBand(view) }); }

  get cursor() { const grip = this.#held?.grip ?? this.#over; return grip ? cursorOf(grip) : this.#extent ? 'grab' : 'crosshair'; }

  start() { this.#stopWatching = this.view.on('view', () => this.#show()); }

  stop() {
    this.#stopWatching();
    this.clear();
  }

  /** 範囲を決める前に戻す */
  clear() {
    this.band.cancel();
    this.#held = this.#over = null;
    this.#set(null);
  }

  #set(extent) {
    this.#extent = extent;
    this.#show();
  }

  #show() {
    if (!this.#extent) {
      this.#node?.remove();
      this.#node = null;
    } else {
      if (!this.#node) this.view.host.append(this.#node = h('div.range-frame', {}, GRIPS.map(([right, down]) => h(`span.range-grip${right || down ? '' : '.center'}`, { style: `left: ${(right + 1) * 50}%; top: ${(down + 1) * 50}%` }, right || down ? null : icon('move')))));
      const [left, top, right, bottom] = this.#box();
      Object.assign(this.#node.style, { left: `${left}px`, top: `${top}px`, width: `${right - left}px`, height: `${bottom - top}px` });
    }
    this.tools.refresh();
  }

  /** 画面での枠 [左, 上, 右, 下]。画面の外の遠い所は、画面のすぐ外に寄せる（辺の印が、いつも見えている所の真ん中に来る） */
  #box() {
    const { rig } = this.view, [west, south, east, north] = this.#extent, { target, metersPerPixel: size, width, height } = rig;
    const across = (e) => Math.min(width + OUTSIDE, Math.max(-OUTSIDE, width / 2 + (e - target.e) / size)), down = (n) => Math.min(height + OUTSIDE, Math.max(-OUTSIDE, height / 2 - (n - target.n) / size));
    return [across(west), down(north), across(east), down(south)];
  }

  /** 画面の点の下の、つかめる所（なければ null） */
  #find(at) {
    if (!this.#extent || !at) return null;
    const [left, top, right, bottom] = this.#box(), { px, py } = at;
    /** 近い方の端（-1・1）。どちらの端からも離れていれば 0、枠の外なら null */
    const side = (value, low, high, reach) => {
      const [a, b] = [Math.abs(value - low), Math.abs(value - high)];
      return value < low - reach || value > high + reach ? null : Math.min(a, b) > reach ? 0 : a < b ? -1 : 1;
    };
    const [corner, edge] = [CORNER_PX, SIDE_PX].map((reach) => [side(px, left, right, reach), side(py, top, bottom, reach)]);
    if (corner[0] && corner[1]) return corner;
    if (edge.includes(null)) return null;
    if (edge[0] || edge[1]) return edge;
    return Math.hypot(px - (left + right) / 2, py - (top + bottom) / 2) <= CORNER_PX ? edge : null;
  }

  move(at) {
    const over = this.#find(at);
    if (`${over}` === `${this.#over}`) return;
    this.#over = over;
    this.view.canvas.style.cursor = this.cursor;
  }

  grab(at) {
    if (!this.#extent) return this.band.start(at);
    const grip = this.#find(at);
    this.#held = grip && { grip, from: this.view.pick(at.px, at.py), extent: this.#extent };
    return !!grip;
  }

  drag(at) {
    if (!this.#held) { this.band.move(at); return; }
    const { grip: [right, down], from, extent: [west, south, east, north] } = this.#held, to = this.view.pick(at.px, at.py), dx = to.e - from.e, dy = to.n - from.n;
    const least = LEAST_PX * this.view.rig.metersPerPixel;                 // 反対側の辺を越えて、裏返らないようにする
    this.#set(!right && !down ? [west + dx, south + dy, east + dx, north + dy] : [
      right < 0 ? Math.min(west + dx, east - least) : west, down > 0 ? Math.min(south + dy, north - least) : south,
      right > 0 ? Math.max(east + dx, west + least) : east, down < 0 ? Math.max(north + dy, south + least) : north]);
  }

  drop(done) {
    if (this.#held) {
      const { extent } = this.#held;
      this.#held = null;
      if (!done) this.#set(extent);
      return;
    }
    const box = this.band.end(done && LEAST_PX), least = LEAST_PX * this.view.rig.metersPerPixel;
    if (box && box[2] - box[0] >= least && box[3] - box[1] >= least) this.#set(box);
  }

  /** つかんでいる途中なら、つかむ前に戻す。範囲を決めたあとなら、囲む前に戻す。どちらでもなければ、道具を終わる */
  escape() {
    if (this.#saving || this.band.cancel()) return true;
    if (this.#held) { this.drop(false); return true; }
    if (!this.#extent) return false;
    this.clear();
    return true;
  }

  key(ev) {
    if (this.#saving) return true;                     // 保存している間は、ほかの操作を受け付けない
    if (ev.key !== 'Enter' || !this.#extent || ev.target.closest?.('button')) return false;
    if (!ev.repeat) this.#save();
    return true;
  }

  async #save() {
    if (this.#saving || !this.#extent || this.#problem(this.#sheet)) return;
    this.#saving = true;
    this.tools.refresh();
    try {
      if (await this.onSave(this.#extent)) this.tools.use(null);
    } finally {
      this.#saving = false;
      this.tools.refresh();
    }
  }

  get #sheet() { return sheetOf(this.#extent, this.view.scale); }

  /** 保存できない理由（できるなら空） */
  #problem({ width, height, scale }) {
    return width * height > MOST_DOTS || Math.max(width, height) > MOST_SIDE ? `範囲が広すぎます。範囲を小さくするか、画面の縮尺を 1:${num(roomyScale({ width, height, scale }))} くらいにしてください。` : '';
  }

  card() {
    const title = 'GeoPDF：書き出す範囲', cancel = { label: 'キャンセル', disabled: this.#saving, run: () => this.tools.use(null) };
    if (!this.#extent) return { title, rows: [], note: '書き出す範囲を、ドラッグで囲んでください。', buttons: [cancel] };
    const sheet = this.#sheet, { extent: [west, south, east, north], width, height, scale, paper } = sheet, [wide, tall] = [east - west, north - south], problem = this.#problem(sheet);
    const note = this.#saving ? '保存しています' : problem
      || (width * height > PHONE_DOTS ? `範囲が広いので、スマートフォンでは開けないことがあります（1:${num(roomyScale(sheet))} くらいがおすすめです）。` : '');
    return {
      title, note, rows: [['縮尺', `1:${num(scale)}`], ['範囲', `${num(wide)} × ${num(tall)} m（${num(wide * tall / 1e4, 1)} ha）`], ['紙の大きさ', `${paper.map((length) => num(length * 100, 1)).join(' × ')} cm`]],
      buttons: [{ label: 'GeoPDF を保存（350 DPI）', primary: true, disabled: this.#saving || !!problem, run: () => this.#save() }, cancel],
    };
  }
}
