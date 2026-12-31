/**
 * 水文解析の計算：標高の表から、流向・集水面積・谷線（流路網）・集水域を求める。画面には関わらない（flow-worker.js の中で動く）。
 *  0. 標高のない所の手当て：細い隙間（DEM のつなぎ目など）は、両側の標高から補う。残った穴（池・建物など）は、まわりで一番低い高さの平らな水面とみなす
 *  1. くぼ地埋め：Priority-Flood 法（Barnes ほか 2014。斜面のセルを待ち行列だけで片づける、Zhou ほか 2016 の速い版）。低い縁から順に水を満たし、どのセルの水も、必ず DEM の外へ流れ出るようにする
 *  2. 流向：D8 法（O'Callaghan & Mark 1984）。まわり8セルのうち、いちばん急に下る1つへ、すべての水を流す。埋めた平らな所は、水のあふれる所へ向かう一番近い道すじにする
 *     DEM の端のセルでは、内側と同じ傾きが外まで続いているとみなして、外の標高を見積もる（こうしないと、外へ下る斜面の水が端を伝って流れ、実際にはない谷線ができる）
 *  3. 集水面積：自分と、上流のすべてのセルの数 × 1セルの面積。谷線も集水域も、これだけをもとにするので、同じ地点の面積は必ず一致する
 *  解析範囲（range。ポリゴンの中に真ん中のあるセルの印）の使い方は2つ：計算は表の全体で行い、答えだけを範囲の中に限る（limit。範囲の外から流れ込む水も数える）か、範囲の外を「標高なし」にしてから計算する（grid.only。範囲の中に降った水だけを数える）
 *
 *  表は、まわりを1セルずつ「標高なし」で囲んだ (w+2)×(h+2) の並びで持つ（端のセルだけを特別に扱わずに済む）。セルの番号 k は、この並びの中の番号。
 *  方角の番号は、東から時計回り（東 0・南東 1・南 2・南西 3・西 4・北西 5・北 6・北東 7）
 */
import { clamp } from '../core/format.js';
import { simplify } from '../core/geometry.js';
import { Problem } from '../core/problem.js';
import { NODATA, NODATA_LIMIT } from '../io/dem-format.js';
import { degreesOf, rise } from './horn.js';

const EAST = [1, 1, 0, -1, -1, -1, 0, 1], SOUTH = [0, 1, 1, 1, 0, -1, -1, -1];      // 方角ごとの、1セル分の動き
const OUT = 8, UNSEEN = 254, NONE = 255;     // 流向の表の、方角ではない値：DEM の外へ流れ出る・まだ調べていない・標高なし
const DONE = 255;                            // 流れ込むセルの数の表で、集計を終えた印
const CORNER = 4;                            // 輪の、曲がり角の差（外へ曲がる数 − 内へ曲がる数）
const SMOOTH = 2;                            // 谷線の、階段のような折れをならす回数
const SLACK = 0.15;                          // 谷線の点を減らすときの許容幅（セルの大きさに対する割合）
const BESIDE = 1.5;                          // 谷線のレイヤの線から、流れのセルを探す広さ（セルの対角の長さに対する割合。線は、折れをならしてあるので、セルの真ん中からは少しずれる）
const NARROW = 2;                            // 両側の標高から補う、細い隙間の幅の上限（セル。表の囲みは1セルなので、3 以上にするときは #bridge の端の扱いも見直す）
const SLIT = 10;                             // 幅がこれ以下で、向こう側にまた標高のある「標高なし」は、DEM の端ではなく、隙間かもしれないとみなす（セル）
const MOSTLY = 0.75;                         // 集水域が「標高なし」に触れている所のうち、隙間かもしれない所が、この割合より多ければ、隙間とみなす（DEM の縁がぎざぎざなだけなら、少ない）
const SLIGHT = 0.01;                         // 穴を通る水が、集水面積のこの割合より少なければ、面積への影響はないとみなす
const HOLE = 1, NEAR = 2;                    // 穴の印の表（gaps）の値：穴のセル・穴から2つ目のセル
const FAINT = 0.5;                           // 谷線のない所で、水のよく集まる筋とみなす、集水面積の割合（範囲の中の最大に対して）
const REPORT = 1 << 20;                      // 進み具合を知らせる間隔（セルの数）
export const LEVEL_STEP = 8;                 // 粒の表（field）の、集水面積の段階：セルの数が2倍になるごとに、これだけ増える

/** 伸びる整数の並び（先に入れたものから取り出せる） */
class Queue {
  items = new Int32Array(1 << 16);
  from = 0;
  to = 0;

  get isEmpty() { return this.from === this.to; }

  push(value) {
    if (this.to === this.items.length) this.#makeRoom();
    this.items[this.to++] = value;
  }

  shift() {
    const value = this.items[this.from++];
    if (this.from === this.to) this.from = this.to = 0;
    return value;
  }

  #makeRoom() {
    const { items, from, to } = this, next = from > items.length / 2 ? items : new Int32Array(items.length * 2);
    next.set(items.subarray(from, to));
    Object.assign(this, { items: next, from: 0, to: to - from });
  }
}

/** 低いセルから順に取り出せる入れ物（二分ヒープ） */
class Heap {
  heights = new Float32Array(1 << 16);
  cells = new Int32Array(1 << 16);
  size = 0;

  push(cell, height) {
    if (this.size === this.cells.length) {
      for (const [name, List] of [['heights', Float32Array], ['cells', Int32Array]]) { const next = new List(this.size * 2); next.set(this[name]); this[name] = next; }
    }
    const { heights, cells } = this;
    let at = this.size++;
    while (at) {
      const parent = (at - 1) >> 1;
      if (heights[parent] <= height) break;
      heights[at] = heights[parent];
      cells[at] = cells[parent];
      at = parent;
    }
    heights[at] = height;
    cells[at] = cell;
  }

  pop() {
    const { heights, cells } = this, top = cells[0], size = --this.size, height = heights[size], cell = cells[size];
    let at = 0;
    for (;;) {
      let child = at * 2 + 1;
      if (child >= size) break;
      if (child + 1 < size && heights[child + 1] < heights[child]) child++;
      if (heights[child] >= height) break;
      heights[at] = heights[child];
      cells[at] = cells[child];
      at = child;
    }
    heights[at] = height;
    cells[at] = cell;
    return top;
  }
}

/** 標高の表 data（1行が stride セル）の、start 番目を左上とする w×h の部分を、まわりを1セルずつ「標高なし」で囲んだ表にする */
export function framed(data, w, h, start = 0, stride = w) {
  const table = new Float32Array((w + 2) * (h + 2)).fill(NODATA);
  for (let j = 0, from = start; j < h; j++, from += stride) table.set(data.subarray(from, from + w), (j + 1) * (w + 2) + 1);
  return table;
}

export class Watershed {
  range = null;                                // 解析範囲の中のセルの印（表と同じ並び。null なら全体）

  #bridges;                                    // 細い隙間を補ったセル
  #kept = null;                                // 範囲の外を「標高なし」にしたときの、範囲の中のセルの印
  #beside = new Map();                         // 穴から2つ目のセル → その穴の一覧 [{ shore（縁のすぐ内側の、穴のセルの一覧）, size（2つ目のセルの数） }]

  /** grid = { z（framed の表）, w, h（囲みを除いたセルの数）, x0, y0（左上の角の座標）, rx, ry（セルの大きさ m）, only（この面の集まりの中だけで計算する。省ける） }、report(文字, 0〜1)：進み具合 */
  constructor({ only = null, ...grid }, report = () => {}) {
    Object.assign(this, grid);
    this.wide = this.w + 2;
    this.around = EAST.map((e, d) => e + SOUTH[d] * this.wide);                       // 方角ごとの、となりのセルの番号の差
    this.lengths = EAST.map((e, d) => Math.hypot(e * this.rx, SOUTH[d] * this.ry));    // 方角ごとの、となりのセルまでの距離 m
    this.cellArea = this.rx * this.ry;
    this.#bridges = this.#bridge();
    if (only) this.#cutOut(only);
    this.gaps = this.#closeGaps();
    const filled = this.#flood(report);
    this.#aim(filled, report);
    this.#count(report);
  }

  // ---- 解析範囲 ----

  /** 答えを、面の集まり polygons（[外側の輪, 穴…] の一覧。重なっていてもよい）の中だけに限る。null なら、限らない */
  limit(polygons) {
    this.range = polygons && this.#cellsIn(polygons);
    if (this.range && !this.range.some((isIn, k) => isIn && this.z[k] >= NODATA_LIMIT)) throw new Problem('解析範囲に、DEM がありません。');
  }

  /** polygons の外を「標高なし」にする */
  #cutOut(polygons) {
    this.limit(polygons);
    const { z, range } = this;
    for (let k = 0; k < z.length; k++) if (!range[k]) z[k] = NODATA;
    this.#kept = range;
  }

  /** polygons の中に真ん中のあるセルの印：行ごとに、輪と交わる所を求め、2つずつの間を塗る */
  #cellsIn(polygons) {
    const { w, h, wide, x0, y0, rx, ry } = this, table = new Uint8Array(wide * (h + 2)), rowOf = (y) => Math.floor((y0 - y) / ry - 0.5), columnOf = (x) => clamp(Math.ceil((x - x0) / rx - 0.5), 0, w);
    for (const polygon of polygons) {
      const rows = new Map();
      for (const ring of polygon) {
        for (let i = 1; i < ring.length; i++) {
          const [ax, ay] = ring[i - 1], [bx, by] = ring[i];
          for (let j = Math.max(0, rowOf(Math.max(ay, by)) + 1), last = Math.min(h - 1, rowOf(Math.min(ay, by))); j <= last; j++) {
            if (!rows.has(j)) rows.set(j, []);
            rows.get(j).push(ax + (y0 - (j + 0.5) * ry - ay) / (by - ay) * (bx - ax));
          }
        }
      }
      for (const [j, xs] of rows) {
        const start = (j + 1) * wide + 1;
        xs.sort((a, b) => a - b);
        for (let n = 1; n < xs.length; n += 2) table.fill(1, start + columnOf(xs[n - 1]), start + columnOf(xs[n]));
      }
    }
    return table;
  }

  // ---- 用意：くぼ地埋め・流向・集水面積 ----

  /**
   * 向かい合う両側に標高のある、幅 NARROW セル以下の「標高なし」を、両側の標高から補う（東西・南北・ななめ2つの、両側のそろう向きの平均。近いほど重くみる）→ 補ったセルの一覧
   * 穴と同じ「平らな水面」にすると、細い隙間は深い溝になり、上流の水を、別の沢へ運んでしまう
   */
  #bridge() {
    const { z, around, lengths, wide, w, h } = this, cells = [], heights = [];
    for (let j = 1; j <= h; j++) {
      for (let k = j * wide + 1, end = k + w; k < end; k++) {
        if (z[k] >= NODATA_LIMIT) continue;
        const reach = (step) => { for (let n = 1; n <= NARROW; n++) if (z[k + n * step] >= NODATA_LIMIT) return n; return Infinity; };      // 標高のあるセルまで、何セルか
        let sum = 0, weights = 0;
        for (let d = 0; d < 4; d++) {
          const step = around[d], on = reach(step), back = reach(-step), span = on + back;
          if (span > NARROW + 1) continue;
          const weight = 1 / (span * lengths[d]);
          sum += weight * (z[k + on * step] * back + z[k - back * step] * on) / span;
          weights += weight;
        }
        if (weights) { cells.push(k); heights.push(sum / weights); }
      }
    }
    cells.forEach((k, i) => { z[k] = heights[i]; });              // 補う順で値が変わらないよう、最後にまとめて書く
    return cells;
  }

  /** 細い隙間を補ったセルの数（答えてよいセルだけ） */
  get bridged() { return this.#bridges.reduce((sum, k) => sum + this.#isOpen(k), 0); }

  /** 標高のあるセルに囲まれた「標高なし」の穴（水面・建物など）を、まわりで一番低い高さの平らな水面とみなす → 穴の印の表（穴がなければ null） */
  #closeGaps() {
    const { z, around, range } = this, seen = new Uint8Array(z.length), queue = new Queue(), rims = [];
    /** queue のセルから広がる。visit(となりのセル) は、続けて広げるセルを queue に加える */
    const spread = (visit) => { while (!queue.isEmpty) { const k = queue.shift(); for (const step of around) visit(k + step); } };
    // DEM の外側とつながっている「標高なし」に、印を付ける（囲みのセルは、すべてつながっている。範囲の外として抜いた所は、囲まれていても外側とみなす）
    for (let k = 0; k < (range ? z.length : 1); k++) if (!range?.[k]) { seen[k] = 1; queue.push(k); }
    spread((n) => { if (n >= 0 && n < z.length && !seen[n] && z[n] < NODATA_LIMIT) { seen[n] = 1; queue.push(n); } });

    let gaps = null;
    const hole = [];
    for (let start = 0; start < z.length; start++) {
      if (seen[start] || z[start] >= NODATA_LIMIT) continue;
      gaps ??= new Uint8Array(z.length);
      let low = Infinity;
      const rim = new Set();
      hole.length = 0;
      seen[start] = 1;
      queue.push(start);
      hole.push(start);
      spread((n) => {
        if (z[n] >= NODATA_LIMIT) { rim.add(n); if (z[n] < low) low = z[n]; } else if (!seen[n]) { seen[n] = 1; queue.push(n); hole.push(n); }
      });
      for (const k of hole) { z[k] = low; gaps[k] = HOLE; }
      rims.push(rim);
    }
    for (const rim of rims) this.#ring(rim, gaps);
    return gaps;
  }

  /**
   * 穴のまわりの、縁 rim のもう1つ外側のセルに、印を付ける。集水域が穴に掛かっているかは、このセルで見る。
   * 縁そのものでは、見分けられない：水面は、まわりで一番低い高さなので、縁の水は、どちら側でも穴へ落ちる
   */
  #ring(rim, gaps) {
    const { z, around } = this, shore = new Set(), ring = new Set();
    for (const k of rim) for (const step of around) { const n = k + step; if (gaps[n] === HOLE) shore.add(n); else if (z[n] >= NODATA_LIMIT && !rim.has(n)) ring.add(n); }
    const hole = { shore: [...shore], size: ring.size };
    for (const k of ring) {
      gaps[k] = NEAR;
      if (this.#beside.has(k)) this.#beside.get(k).push(hole); else this.#beside.set(k, [hole]);
    }
  }

  /** くぼ地を埋める → 埋めた標高の表。あわせて、水の来た向き（どのセルから満たされたか）を、仮の流向として dir に書く */
  #flood(report) {
    const { z, around, wide, w, h } = this, filled = z.slice(), dir = new Uint8Array(z.length), heap = new Heap(), pool = new Queue(), slope = new Queue();
    for (let k = 0; k < z.length; k++) dir[k] = z[k] < NODATA_LIMIT ? NONE : UNSEEN;
    for (let j = 1; j <= h; j++) {
      for (let i = 1; i <= w; i++) {
        const k = j * wide + i;
        if (dir[k] === UNSEEN && around.some((step) => dir[k + step] === NONE)) { dir[k] = OUT; heap.push(k, filled[k]); }
      }
    }
    let done = 0, next = REPORT;
    const total = w * h;
    while (heap.size) {
      pool.push(heap.pop());
      while (!pool.isEmpty) {                         // 平らな所と、くぼ地：水面の高さ level までを満たす
        const c = pool.shift(), level = filled[c];
        done++;
        for (let d = 0; d < 8; d++) {
          const n = c + around[d];
          if (dir[n] !== UNSEEN) continue;
          dir[n] = d ^ 4;
          if (filled[n] <= level) { filled[n] = level; pool.push(n); } else slope.push(n);
        }
      }
      while (!slope.isEmpty) {                        // 斜面：水面から上へ、登れるだけ登る。まだ調べていない低いセルに出会ったら、そこから水があふれるかもしれないので、順番を待つ
        const c = slope.shift(), height = filled[c];
        let waits = false;
        for (let d = 0; d < 8; d++) {
          const n = c + around[d];
          if (dir[n] !== UNSEEN) continue;
          if (filled[n] > height) { dir[n] = d ^ 4; slope.push(n); } else waits = true;
        }
        if (waits) heap.push(c, height); else done++;
      }
      if (done >= next) { next = done + REPORT; report('くぼ地を埋めています', Math.min(1, done / total) * 0.6); }
    }
    this.dir = dir;
    return filled;
  }

  /** 流向を決める：いちばん急に下るとなりへ（DEM の外の方が急なら、外へ）。下るとなりがない（埋めて平らになった）セルは、仮の流向のまま */
  #aim(filled, report) {
    const { dir, around, lengths, wide, h } = this;
    for (let j = 1; j <= h; j++) {
      for (let c = j * wide + 1, end = c + wide - 2; c < end; c++) {
        if (dir[c] === NONE) continue;
        const height = filled[c];
        let best = 0;
        for (let d = 0; d < 8; d++) {
          const n = c + around[d], isOutside = dir[n] === NONE, back = c - around[d];
          if (isOutside && dir[back] === NONE) continue;
          const fall = (isOutside ? filled[back] - height : height - filled[n]) / lengths[d];
          if (fall > best) { best = fall; dir[c] = isOutside ? OUT : d; }
        }
      }
      if (!(j % 512)) report('流れの向きを調べています', 0.6 + 0.2 * j / h);
    }
  }

  /** 集水面積（セルの数）を数える：上流に何もないセルから、合流してすべてがそろう所まで、順に下りながら足していく */
  #count(report) {
    const { dir, around, wide, h } = this, waiting = new Uint8Array(dir.length), count = new Uint32Array(dir.length);
    for (let c = 0; c < dir.length; c++) {
      if (dir[c] === NONE) { waiting[c] = DONE; continue; }
      count[c] = 1;
      if (dir[c] < OUT) waiting[c + around[dir[c]]]++;
    }
    for (let j = 1; j <= h; j++) {
      for (let start = j * wide + 1, end = start + wide - 2; start < end; start++) {
        for (let c = start; waiting[c] === 0;) {
          waiting[c] = DONE;
          if (dir[c] >= OUT) break;
          const n = c + around[dir[c]];
          count[n] += count[c];
          waiting[n]--;
          c = n;
        }
      }
      if (!(j % 512)) report('集水面積を数えています', 0.8 + 0.2 * j / h);
    }
    this.count = count;
  }

  // ---- 場所 ----

  /** 面積 m² → セルの数（その面積以上になる、いちばん少ない数） */
  cellsFor(area) { return Math.max(1, Math.ceil(area / this.cellArea - 1e-6)); }

  /** セルの真ん中の座標 */
  centerOf(k) { return [this.x0 + (k % this.wide - 0.5) * this.rx, this.y0 - (Math.floor(k / this.wide) - 0.5) * this.ry]; }

  /** 地点を含むセル（表の外なら -1） */
  cellAt([x, y]) {
    const i = Math.floor((x - this.x0) / this.rx), j = Math.floor((this.y0 - y) / this.ry);
    return i < 0 || j < 0 || i >= this.w || j >= this.h ? -1 : (j + 1) * this.wide + i + 1;
  }

  /** 答えてよいセルか（標高があり、解析範囲の中） */
  #isOpen(k) { return this.dir[k] !== NONE && (!this.range || this.range[k] > 0); }

  /** 答えてよいセルの面積の合計 m² */
  openArea() {
    let cells = 0;
    for (let j = 1; j <= this.h; j++) for (let k = j * this.wide + 1, end = k + this.w; k < end; k++) if (this.#isOpen(k)) cells++;
    return cells * this.cellArea;
  }

  /**
   * 流出口にするセルを決める → { cell, moved（地点から、合わせたセルの真ん中までの距離 m。動かさなければ 0） }（標高のない所と、解析範囲の外は null）
   * 地点から reach m 以内で、いちばん近い谷線（集水面積が least セル以上の流れ）に合わせる。reach が 0 なら、その地点のセルのまま。
   * onLine：谷線のレイヤの線に合わせるときの、線の上の点。そのすぐそばの流れのセルにする。
   * 谷線がなければ、いちばん水の集まるセルの FAINT 倍以上が集まる、いちばん近いセルにする（水は下るほど増えるので、「いちばん集まるセル」に合わせると、いつも範囲の端まで下ってしまう）
   */
  outletAt(point, reach = 0, least = 1, onLine = null) {
    const own = this.cellAt(point), { rx, ry, wide, w, h, count, range, x0, y0 } = this, [x, y] = onLine ?? point, far = onLine ? BESIDE * Math.hypot(rx, ry) : reach;
    if (range && !(range[own] > 0)) return null;
    if (!reach) return own < 0 || !this.#isOpen(own) ? null : { cell: own, moved: 0 };
    const first = (value) => Math.max(1, Math.floor(value) + 1), last = (value, size) => Math.min(size, Math.floor(value) + 1);
    const scan = (visit) => {
      for (let j = first((y0 - y - far) / ry); j <= last((y0 - y + far) / ry, h); j++) {
        for (let i = first((x - far - x0) / rx); i <= last((x + far - x0) / rx, w); i++) {
          const k = j * wide + i, length = Math.hypot(x0 + (i - 0.5) * rx - x, y0 - (j - 0.5) * ry - y);
          if ((length <= far || (k === own && !onLine)) && this.#isOpen(k)) visit(k, length);
        }
      }
    };
    let most = 0, cell = -1, distance = Infinity;
    scan((k) => { most = Math.max(most, count[k]); });
    const enough = most >= least ? least : most * FAINT;
    scan((k, length) => { if (count[k] >= enough && (length < distance || (length === distance && count[k] > count[cell]))) { cell = k; distance = length; } });
    if (cell < 0) return null;
    const [e, n] = this.centerOf(cell);
    return { cell, moved: cell === own ? 0 : Math.hypot(e - point[0], n - point[1]) };
  }

  // ---- 谷線（流路網） ----

  /**
   * 集水面積が least セル以上の流れを、合流点（と、解析範囲の境）で区切った線にする → [{ line（座標の並び。上流から下流へ）, order（ストラーラーの次数）, count（下流の端での、合流する前の集水面積。セルの数）, length（m）, top, bottom（両端の標高 m） }]
   */
  streams(least) {
    const { count, dir, around, w, h, wide } = this, isStream = (k) => dir[k] !== NONE && count[k] >= least, links = [];
    /** そのセルへ流れ込む、谷線のセルの数 */
    const inflow = (k) => { let n = 0; for (let d = 0; d < 8; d++) { const from = k + around[d]; if (dir[from] === (d ^ 4) && count[from] >= least) n++; } return n; };
    const meets = new Map();                     // 合流点のセル → { waiting（まだ来ていない流れの数）, order, twins（その次数の流れの数） }
    for (let j = 1; j <= h; j++) {
      for (let k = j * wide + 1, end = k + w; k < end; k++) {
        if (!isStream(k) || inflow(k)) continue;
        // 源頭から、次の合流点まで下る。流れがそろった合流点からは、続けて下る
        for (let start = k, order = 1; start >= 0;) {
          const path = [start];
          let at = start, inlets = 0;
          while (dir[at] < OUT) {
            at += around[dir[at]];
            path.push(at);
            inlets = inflow(at);
            if (inlets > 1) break;
          }
          const isMeeting = inlets > 1;
          for (const run of this.#openParts(path)) links.push(this.#linkOf(run, order, count[isMeeting && run.at(-1) === at ? path.at(-2) : run.at(-1)]));
          start = -1;
          if (!isMeeting) break;
          const meet = meets.get(at) ?? { waiting: inlets, order: 0, twins: 0 };
          meets.set(at, meet);
          if (order > meet.order) Object.assign(meet, { order, twins: 1 }); else if (order === meet.order) meet.twins++;
          if (--meet.waiting) break;
          meets.delete(at);
          order = meet.twins > 1 ? meet.order + 1 : meet.order;
          start = at;
        }
      }
    }
    return links;
  }

  /** 道すじのうち、解析範囲の中を通る所（2セル以上続くもの）の一覧 */
  #openParts(path) {
    if (!this.range) return path.length > 1 ? [path] : [];
    const parts = [[]];
    for (const k of path) if (this.range[k]) parts.at(-1).push(k); else if (parts.at(-1).length) parts.push([]);
    return parts.filter(({ length }) => length > 1);
  }

  /** セルの道すじ → 谷線の1区間。階段のような折れをならす（両端は動かさないので、線どうしは、つながったまま） */
  #linkOf(path, order, count) {
    const line = this.#smooth(path), length = line.reduce((sum, [x, y], i) => (i ? sum + Math.hypot(x - line[i - 1][0], y - line[i - 1][1]) : 0), 0);
    return { line, order, count, length, top: this.z[path[0]], bottom: this.z[path.at(-1)] };
  }

  #smooth(path) {
    let line = path.map((k) => this.centerOf(k));
    for (let turn = 0; turn < SMOOTH; turn++) line = line.map((p, i) => (i && i < line.length - 1 ? [0, 1].map((axis) => (line[i - 1][axis] + p[axis] * 2 + line[i + 1][axis]) / 4) : p));
    return simplify(line, Math.min(this.rx, this.ry) * SLACK);
  }

  // ---- 集水域 ----

  /**
   * 流出口のセル outlet に集まる範囲 → { rings（外側の輪と穴。座標の並び）, count（セルの数）, highest, lowest（流出口の標高）, slope（平均傾斜 度。求められなければ null）,
   *   longest（いちばん遠い所からの、流れに沿った水平距離 m）, isCut（DEM の端に掛かっていて、外からも水が入ってきそうか）, isHoled（DEM の隙間か穴に掛かっていて、面積が違っていそうか） }
   */
  basin(outlet) {
    const { dir, around, lengths, z, wide, gaps } = this, met = new Map(), total = this.count[outlet], cells = new Int32Array(total), away = new Float32Array(total);
    let west = wide, east = 0, north = Infinity, south = 0, highest = -Infinity, slopes = 0, sloped = 0, longest = 0, edges = 0, slits = 0;
    cells[0] = outlet;
    for (let at = 0, used = 1; at < total; at++) {
      const k = cells[at], i = k % wide, j = (k - i) / wide, slope = this.#slopeAt(k);
      if (i < west) west = i;
      if (i > east) east = i;
      if (j < north) north = j;
      if (j > south) south = j;
      if (z[k] > highest) highest = z[k];
      if (slope >= 0) { slopes += slope; sloped++; }
      if (away[at] > longest) longest = away[at];
      if (gaps?.[k] === NEAR) for (const hole of this.#beside.get(k)) met.set(hole, (met.get(hole) ?? 0) + 1);
      let isEdge = false, isSlit = false;                    // 「標高なし」に触れていて、水が、内側へ向かうか、端を伝う（外からも、水が入ってきそう）
      for (let d = 0; d < 8; d++) {
        const n = k + around[d];
        if (dir[n] === (d ^ 4)) { cells[used] = n; away[used++] = away[at] + lengths[d]; }
        else if (!isSlit && dir[n] === NONE && dir[k] < OUT && EAST[d] * EAST[dir[k]] + SOUTH[d] * SOUTH[dir[k]] <= 0) { isEdge = true; isSlit = this.#isSlit(k, d); }
      }
      if (isSlit) slits++; else if (isEdge) edges++;
    }
    // 穴は、まわりが集水域の内と外に分かれているときだけ（まわりがすべて内なら、穴の中を水がどう流れても、面積は変わらない）
    const isSeam = slits > (slits + edges) * MOSTLY, isCut = edges > 0 || (slits > 0 && !isSeam);
    const isHoled = isSeam || [...met].some(([hole, inside]) => inside < hole.size && this.#throughOf(hole) >= total * SLIGHT);
    return { rings: this.#outline(cells, west, north, east - west + 1, south - north + 1), count: total, highest, lowest: z[outlet], slope: sloped ? slopes / sloped : null, longest, isCut, isHoled };
  }

  /** セル k の、方角 d の側の「標高なし」が、隙間かもしれないか（すぐ向こうに、また標高があるか） */
  #isSlit(k, d) {
    if (this.#kept && !this.#kept[k + this.around[d]]) return false;                  // 解析範囲の外として抜いた所
    const column = k % this.wide, room = [Infinity, this.w - column, column - 1].at(EAST[d]), last = Math.min(SLIT + 1, room);
    for (let n = 2; n <= last; n++) if (this.z[k + n * this.around[d]] >= NODATA_LIMIT) return true;
    return false;
  }

  /** 穴を通る水の量（セルの数）：穴の水は、縁のどこかから出るので、縁のすぐ内側のセルの中で、一番大きい集水面積 */
  #throughOf({ shore }) { return shore.reduce((most, k) => Math.max(most, this.count[k]), 0); }

  /** セルの傾斜（度）。まわり 3×3 セルから求める（Horn の方法。DemLayer の slopeAt と同じ）。求められなければ -1 */
  #slopeAt(k) {
    const { z, wide, rx, ry, gaps } = this, a = z[k - wide - 1], b = z[k - wide], c = z[k - wide + 1], d = z[k - 1], f = z[k + 1], g = z[k + wide - 1], h = z[k + wide], m = z[k + wide + 1];
    if (Math.min(a, b, c, d, f, g, h, m) < NODATA_LIMIT) return -1;
    if (gaps && (gaps[k] === HOLE || this.around.some((step) => gaps[k + step] === HOLE))) return -1;
    return degreesOf(rise(a, d, g, c, f, m, rx), rise(a, b, c, g, h, m, ry));
  }

  /**
   * セルの集まりの輪郭 → 輪の一覧（外側が先頭）。
   *  セルの辺の真ん中どうしを結んで、階段の角を落とす。外へ曲がる角で減る面積と、内へ曲がる角で増える面積は等しく、輪を一周すると、外へ曲がる角の方が必ず4つ多い。
   *  その4つだけは角を残すので、囲む面積は、セルの面積の合計とちょうど同じになる。角だけでつながったセルは、ひとつながりとみなす（流れは斜めにも進むため）
   */
  #outline(cells, west, north, columns, rows) {
    const { wide, x0, y0, rx, ry } = this, row = columns + 2, mask = new Uint8Array(row * (rows + 2)), INSIDE = 1, TRACED = 2, rings = [];
    for (const k of cells) { const i = k % wide; mask[((k - i) / wide - north + 1) * row + i - west + 1] = INSIDE; }
    const has = (i, j) => mask[j * row + i] > 0, place = ([i, j]) => [x0 + (i + west - 2) * rx, y0 - (j + north - 2) * ry];
    for (let j = 1; j <= rows; j++) {
      for (let i = 1; i <= columns; i++) {
        if (mask[j * row + i] !== INSIDE || has(i, j - 1)) continue;
        // セル (i, j) の上の辺から、中を右手に見ながら、ひとまわりする
        const steps = [];                                    // [向き, 通った辺の始まりの角]
        let x = i, y = j, d = 0;                             // d：東 0・南 1・西 2・北 3
        do {
          if (d === 0) mask[y * row + x] = TRACED;
          steps.push([d, x, y]);
          x += [1, 0, -1, 0][d];
          y += [0, 1, 0, -1][d];
          const left = has(x - [0, 0, 1, 1][d], y - [1, 0, 0, 1][d]), right = has(x - [0, 1, 1, 0][d], y - [0, 0, 1, 1][d]);
          d = (d + (left ? 3 : right ? 0 : 1)) % 4;
        } while (x !== i || y !== j || d !== 0);
        rings.push(roundOff(steps).map(place));
      }
    }
    return rings.map((ring) => ({ ring, size: ring.reduce((sum, [ax, ay], k) => { const [bx, by] = ring[k + 1] ?? ring[0]; return sum + (ax - ring[0][0]) * (by - ring[0][1]) - (bx - ring[0][0]) * (ay - ring[0][1]); }, 0) }))
      .sort((a, b) => a.size - b.size).map(({ ring }) => ring);      // 外側の輪だけが時計回り（面積が負）
  }

  // ---- 水の流れの表示 ----

  /**
   * 粒を流すための表 → { angle（流れの向き。東から時計回りに一周を 256 等分した番号）, level（集水面積の段階。1 が1セル、LEVEL_STEP 増えるごとに2倍。0 は標高なしか、解析範囲の外） }。囲みを除いた w×h の並び
   * 向きは、D∞ 法（Tarboton 1997）：まわりの8つの三角形の斜面のうち、いちばん急なものの傾きの向き。下る斜面がない所（くぼ地・平らな所）は、流向 dir のまま。DEM の外へ流れ出る所は、まっすぐ外へ
   */
  field(report = () => {}) {
    const { z, dir, count, around, lengths, w, h, wide, rx, ry } = this, angle = new Uint8Array(w * h), level = new Uint8Array(w * h);
    for (let j = 0; j < h; j++) {
      for (let i = 0; i < w; i++) {
        const k = (j + 1) * wide + i + 1, at = j * w + i;
        if (!this.#isOpen(k)) continue;
        level[at] = Math.min(255, 1 + Math.round(Math.log2(count[k]) * LEVEL_STEP));
        const isLast = dir[k] === OUT;
        let best = -Infinity, turn = dir[k] * 32;
        for (let d = 0; isLast && d < 8; d++) {
          const fall = dir[k + around[d]] === NONE && dir[k - around[d]] !== NONE ? (z[k - around[d]] - z[k]) / lengths[d] : -Infinity;
          if (fall > best) { best = fall; turn = d * 32; }
        }
        best = 0;
        for (let d = 0; !isLast && d < 8; d++) {
          // 三角形：セルの真ん中・まっすぐのとなり a（東西南北）・ななめのとなり b
          const straight = d % 2 ? (d + 1) % 8 : d, slant = d % 2 ? d : d + 1, za = z[k + around[straight]], zb = z[k + around[slant]];
          if (Math.min(za, zb) < NODATA_LIMIT) continue;
          const isAcross = straight % 4 === 0, near = isAcross ? rx : ry, side = isAcross ? ry : rx, down = (z[k] - za) / near, across = (za - zb) / side, widest = Math.atan2(side, near);
          let lean = Math.atan2(across, down), fall = Math.hypot(down, across);
          if (lean < 0) { lean = 0; fall = down; } else if (lean > widest) { lean = widest; fall = (z[k] - zb) / Math.hypot(near, side); }
          if (fall > best) { best = fall; turn = straight * 32 + (d % 2 ? -1 : 1) * lean / Math.PI * 128; }
        }
        if (!isLast && Math.abs((turn - dir[k] * 32 + 384) % 256 - 128) > 32) turn = dir[k] * 32;      // くぼ地の中で、底へ向かう斜面：埋めたあとの、出口へ向かう向きにする
        angle[at] = Math.round(turn + 256) % 256;
      }
      if (!(j % 512)) report('水の流れる向きを調べています', j / h);
    }
    return { angle, level };
  }
}

/** ひとまわりした辺の並び [[向き, 始まりの角 x, y]…] → 角を落とした輪（始点と終点は同じ点） */
function roundOff(steps) {
  const MOVES = [[1, 0], [0, 1], [-1, 0], [0, -1]], turnAt = (k) => (steps[(k + 1) % steps.length][0] - steps[k][0] + 4) % 4;      // 1：右（外）へ曲がる、3：左（内）へ曲がる
  const outward = steps.reduce((sum, _, k) => sum + [0, 1, 0, -1][turnAt(k)], 0) > 0 ? 1 : 3, points = [];
  let spare = CORNER;
  steps.forEach(([d, x, y], k) => {
    const [dx, dy] = MOVES[d];
    points.push([x + dx / 2, y + dy / 2]);
    if (turnAt(k) === outward && spare) { spare--; points.push([x + dx, y + dy]); }
  });
  // 同じ向きに続く点を省く
  const isTurn = (_, k) => { const [ax, ay] = points.at(k - 1), [x, y] = points[k], [bx, by] = points[(k + 1) % points.length]; return (x - ax) * (by - y) !== (y - ay) * (bx - x); };
  const ring = points.filter(isTurn);
  return [...ring, ring[0]];
}
