/**
 * ラスタを、別の升目（座標系・セルの大きさ・位置の違うもの）に置き直す計算。投影変換・モザイク・ラスタ演算・地形フォロー用 DSM 変換で共通に使う。
 *  升目 grid = { x0, y0（左上の角）, rx, ry（1セルの大きさ）, w, h }。升目の上の位置 (u, v) は、左上のセルの真ん中を (0, 0) とする。
 */
import { isGeographic, isSameFrame, transformer } from '../core/crs.js';
import { clamp } from '../core/format.js';
import { growBox } from '../core/geometry.js';
import { NODATA, NODATA_LIMIT } from '../io/dem-format.js';

const KNOT = 16;                       // 座標の変換は、このセルの数おきに正確に行い、間は比例で求める（0.5 m メッシュなら 8 m おき。ずれは 0.01 mm 未満）
const SIDES = 32;                      // 範囲の4辺を、この数に分けて変換する（座標系が変わると、辺がわずかに曲がるため）
const SNUG = 0.01;                     // 升目のずれがこれより小さければ、ちょうど同じ升目とみなす（セルの大きさに対する割合）
const COARSER = 1.5;                   // 出力のセルが、もとのこの倍より大きければ、まわり4セルの補間ではなく、入るセルの平均にする
const AROUND = 8;                      // 変換したあとのセルの大きさを調べるときに見る、真ん中のまわりのセルの数
const TIDY = [1, 2, 2.5, 5, 10];       // 切りのよいセルの大きさ（× 10 の累乗）

export const boxOf = ({ x0, y0, rx, ry, w, h }) => [x0, y0 - h * ry, x0 + w * rx, y0];

/** 範囲 [西, 南, 東, 北] を、座標系 from から to に変換して、囲む範囲 */
export function convertBox([west, south, east, north], from, to) {
  if (isSameFrame(from, to)) return [west, south, east, north];
  const convert = transformer(from, to), along = Array.from({ length: SIDES + 1 }, (_, k) => k / SIDES);
  return growBox(along.flatMap((t) => [[west + (east - west) * t, south], [west + (east - west) * t, north], [west, south + (north - south) * t], [east, south + (north - south) * t]]).map(convert));
}

/** メートルのセルの大きさを、ほぼ同じなら切りのよい数に、そうでなければ3けたにそろえる */
export function tidy(size) {
  const power = 10 ** Math.floor(Math.log10(size)), nice = TIDY.map((n) => n * power).find((n) => Math.abs(n / size - 1) < 0.03);
  return Number((nice ?? size).toPrecision(3));
}

/** 範囲 box を囲む升目。セルの境目を、座標が大きさの整数倍になる所に置く（別々に変換した図郭どうしも、同じ升目にそろう） */
function gridOver([west, south, east, north], size) {
  const left = Math.floor(west / size + SNUG), top = Math.ceil(north / size - SNUG);
  return { x0: left * size, y0: top * size, rx: size, ry: size, w: Math.max(1, Math.ceil(east / size - SNUG) - left), h: Math.max(1, top - Math.floor(south / size + SNUG)) };
}

/** 升目のうち、範囲 [西, 南, 東, 北] に掛かるセルだけの升目（掛からなければ null） */
export function clipGrid({ x0, y0, rx, ry, w, h }, [west, south, east, north]) {
  const left = clamp(Math.floor((west - x0) / rx + SNUG), 0, w), right = clamp(Math.ceil((east - x0) / rx - SNUG), 0, w), top = clamp(Math.floor((y0 - north) / ry + SNUG), 0, h), bottom = clamp(Math.ceil((y0 - south) / ry - SNUG), 0, h);
  return right > left && bottom > top ? { x0: x0 + left * rx, y0: y0 - top * ry, rx, ry, w: right - left, h: bottom - top } : null;
}

/** source を座標系 from から to に置き直すときの、出力の升目。cell：セルの大きさ（出力の座標の単位。0 なら、1セルの広さが、もととほぼ同じになる大きさ） */
export function warpedGrid(source, from, to, cell) {
  if (!cell && isSameFrame(from, to)) return source;
  const convert = transformer(from, to), box = boxOf(source), x = (box[0] + box[2]) / 2, y = (box[1] + box[3]) / 2, dx = source.rx * AROUND, dy = source.ry * AROUND;
  const [[ax, ay], [bx, by], [cx, cy], [ex, ey]] = [[x - dx, y], [x + dx, y], [x, y - dy], [x, y + dy]].map(convert), own = Math.sqrt(Math.abs((bx - ax) * (ey - cy) - (by - ay) * (ex - cx))) / (2 * AROUND);
  return gridOver(convertBox(box, from, to), cell || (isGeographic(to) ? own : tidy(own)));
}

/** 出力の升目の、1行分のセルの真ん中が、もとの升目のどこに当たるかを求めるもの。place(列, 行) → [u, v]：1か所の正確な計算。上の行から順に使う */
export class Placer {
  #upper = null;
  #lower = null;
  #knot = null;

  constructor(columns, place) {
    Object.assign(this, { columns, place, us: new Float64Array(columns), vs: new Float64Array(columns) });
  }

  #knots(j) { return Array.from({ length: Math.ceil(this.columns / KNOT) + 1 }, (_, k) => this.place(k * KNOT, j)); }

  /** j 行目の位置を、us・vs に入れる */
  row(j) {
    const knot = Math.floor(j / KNOT), down = j % KNOT / KNOT, { us, vs, columns } = this;
    if (knot !== this.#knot) {
      this.#upper = knot - 1 === this.#knot ? this.#lower : this.#knots(knot * KNOT);
      this.#lower = this.#knots((knot + 1) * KNOT);
      this.#knot = knot;
    }
    for (let i = 0; i < columns; i++) {
      const k = Math.floor(i / KNOT), across = i % KNOT / KNOT, a = this.#upper[k], b = this.#upper[k + 1], c = this.#lower[k], d = this.#lower[k + 1];
      us[i] = (a[0] * (1 - across) + b[0] * across) * (1 - down) + (c[0] * (1 - across) + d[0] * across) * down;
      vs[i] = (a[1] * (1 - across) + b[1] * across) * (1 - down) + (c[1] * (1 - across) + d[1] * across) * down;
    }
  }
}

/** 位置 (u, v) の、なめらかな値：まわり4セルから補間する。4つのどれかに値がなければ、一番近いセルの値 own。z：top 行目から始まる、幅 w・全体の高さ h の表 */
export function smooth(z, top, w, h, u, v, own) {
  const i0 = clamp(Math.floor(u), 0, Math.max(0, w - 2)), j0 = clamp(Math.floor(v), 0, Math.max(0, h - 2)), corner = (j0 - top) * w + i0;
  const nw = z[corner], ne = z[corner + 1], sw = z[corner + w], se = z[corner + w + 1], fu = clamp(u - i0, 0, 1), fv = clamp(v - j0, 0, 1);
  return nw >= NODATA_LIMIT && ne >= NODATA_LIMIT && sw >= NODATA_LIMIT && se >= NODATA_LIMIT ? (nw * (1 - fu) + ne * fu) * (1 - fv) + (sw * (1 - fu) + se * fu) * fv : own;
}

/** もとのラスタ source を、升目 grid に合わせて、行ごとに読むもの */
export class Resampled {
  #reach;                              // 出力の1セルが、もとの何セル分か [横, 縦]

  /**
   * source：もとのラスタ { x0, y0, rx, ry, w, h, bands, rows（RowWindow） }、grid：出力の升目、from・to：もとと出力の座標系、
   * isSmooth：なめらかに補間するか（false なら、一番近いセルの値）
   */
  constructor(source, grid, { from, to, isSmooth }) {
    Object.assign(this, { source, grid, isSmooth });
    const { x0, y0, rx, ry, w, h, bands } = source, convert = transformer(to, from), [west, south, east, north] = convertBox(boxOf(source), from, to);
    const place = (i, j) => { const [x, y] = convert([grid.x0 + (i + 0.5) * grid.rx, grid.y0 - (j + 0.5) * grid.ry]); return [(x - x0) / rx - 0.5, (y0 - y) / ry - 0.5]; };
    // このラスタの掛かる、出力の列と行
    this.left = clamp(Math.floor((west - grid.x0) / grid.rx) - 1, 0, grid.w);
    this.right = clamp(Math.ceil((east - grid.x0) / grid.rx) + 1, 0, grid.w);
    this.first = clamp(Math.floor((grid.y0 - north) / grid.ry) - 1, 0, grid.h);
    this.last = clamp(Math.ceil((grid.y0 - south) / grid.ry) + 1, 0, grid.h);
    const [corner, across, down] = [place(0, 0), place(1, 0), place(0, 1)], [u, v] = corner.map(Math.round);
    this.#reach = [Math.hypot(across[0] - corner[0], down[0] - corner[0]), Math.hypot(across[1] - corner[1], down[1] - corner[1])];
    const end = place(grid.w - 1, grid.h - 1);
    // 升目がそろっているときは、値をそのまま写す：shift は、出力の (0, 0) のセルの、もとの表での列と行
    this.shift = isSameFrame(from, to) && Math.hypot(corner[0] - u, corner[1] - v) < SNUG && Math.hypot(end[0] - u - grid.w + 1, end[1] - v - grid.h + 1) < SNUG ? [u, v] : null;
    this.placer = new Placer(this.right - this.left, (i, j) => place(i + this.left, j));
    this.isPhoto = bands === 4;
    this.size = [w, h];
  }

  /** 出力の top〜bottom の行に掛かるか */
  touches(top, bottom) { return top < this.last && bottom > this.first && this.left < this.right; }

  /** 出力の top〜bottom の行の、値のあるセルを、表 out（top 行目から始まる、升目 grid の幅の表）に書き込む */
  async lay(out, top, bottom) {
    if (!this.touches(top, bottom)) return;
    const from = Math.max(top, this.first), to = Math.min(bottom, this.last);
    if (this.shift) await this.#copy(out, top, from, to); else await this.#place(out, top, from, to);
  }

  async #copy(out, top, from, to) {
    const { source: { rows }, grid, shift: [u, v], size: [w, h], isPhoto } = this, first = Math.max(from, -v), last = Math.min(to, h - v), left = Math.max(0, -u), right = Math.min(grid.w, w - u);
    if (first >= last || left >= right) return;
    const { data, top: start } = await rows.need(first + v, last + v);
    for (let j = first; j < last; j++) {
      for (let i = left, k = (j + v - start) * w + left + u, at = (j - top) * grid.w + left; i < right; i++, k++, at++) {
        if (isPhoto) { if (data[k * 4 + 3]) out.set(data.subarray(k * 4, k * 4 + 4), at * 4); } else if (data[k] >= NODATA_LIMIT) out[at] = data[k];
      }
    }
  }

  async #place(out, top, from, to) {
    const { source: { rows }, grid, placer, left, size: [w, h] } = this, { columns } = placer, count = (to - from) * columns, us = new Float64Array(count), vs = new Float64Array(count);
    let lowest = Infinity, highest = -Infinity;
    for (let j = from; j < to; j++) {
      placer.row(j);
      us.set(placer.us, (j - from) * columns);
      vs.set(placer.vs, (j - from) * columns);
    }
    for (const v of vs) {
      if (v < lowest) lowest = v;
      if (v > highest) highest = v;
    }
    const spare = Math.ceil(this.#reach[1]) + 1;
    if (highest < -0.5 || lowest > h) return;
    const { data, top: start } = await rows.need(Math.floor(lowest) - spare, Math.floor(highest) + spare + 1);
    const value = this.isPhoto ? this.#colorOf(data, start) : this.#valueOf(data, start);
    for (let k = 0; k < count; k++) {
      const u = us[k], v = vs[k], i = Math.round(u), j = Math.round(v);
      if (i >= 0 && j >= 0 && i < w && j < h) value(u, v, (j - start) * w + i, ((k / columns | 0) + from - top) * grid.w + left + k % columns, out);          // 範囲と「値なし」は、一番近いセルで決める
    }
  }

  /** 平均にするとき（出力のセルが、もとよりずっと大きいとき）の、まわりのセルの範囲 [左, 右, 上, 下]。平均にしないなら null */
  #spread() {
    const [across, down] = this.#reach, { size: [w, h] } = this;
    if (!this.isSmooth || Math.max(across, down) <= COARSER) return null;
    return (u, v) => [Math.max(0, Math.ceil(u - across / 2)), Math.min(w - 1, Math.ceil(u + across / 2) - 1), Math.max(0, Math.ceil(v - down / 2)), Math.min(h - 1, Math.ceil(v + down / 2) - 1)];
  }

  #valueOf(z, start) {
    const { size: [w, h], isSmooth } = this, spread = this.#spread();
    return (u, v, k, at, out) => {
      const own = z[k];
      if (own < NODATA_LIMIT) return;
      if (!spread) { out[at] = isSmooth ? smooth(z, start, w, h, u, v, own) : own; return; }
      const [a, b, c, d] = spread(u, v);
      let sum = 0, n = 0;
      for (let j = c; j <= d; j++) for (let i = a, l = (j - start) * w + a; i <= b; i++, l++) if (z[l] >= NODATA_LIMIT) { sum += z[l]; n++; }
      out[at] = n ? sum / n : own;
    };
  }

  #colorOf(z, start) {
    const { size: [w, h], isSmooth } = this, spread = this.#spread();
    return (u, v, k, at, out) => {
      if (!z[k * 4 + 3]) return;
      if (isSmooth) {
        const i0 = clamp(Math.floor(u), 0, Math.max(0, w - 2)), j0 = clamp(Math.floor(v), 0, Math.max(0, h - 2)), [a, b, c, d] = spread ? spread(u, v) : [i0, Math.min(w - 1, i0 + 1), j0, Math.min(h - 1, j0 + 1)], fu = clamp(u - i0, 0, 1), fv = clamp(v - j0, 0, 1);
        let red = 0, green = 0, blue = 0, total = 0;
        for (let j = c; j <= d; j++) {
          for (let i = a, l = ((j - start) * w + a) * 4; i <= b; i++, l += 4) {
            if (!z[l + 3]) continue;
            const weight = spread ? 1 : (i > i0 ? fu : 1 - fu) * (j > j0 ? fv : 1 - fv);
            red += z[l] * weight;
            green += z[l + 1] * weight;
            blue += z[l + 2] * weight;
            total += weight;
          }
        }
        if (total > 0) { out[at * 4] = Math.round(red / total); out[at * 4 + 1] = Math.round(green / total); out[at * 4 + 2] = Math.round(blue / total); }
      } else out.set(z.subarray(k * 4, k * 4 + 3), at * 4);
      out[at * 4 + 3] = 255;
    };
  }
}

/** 出力の表の入れ物：値のないセルだけの行 */
export const emptyRows = (count, bands) => (bands === 4 ? new Uint8Array(count * 4) : new Float32Array(count).fill(NODATA));
