/**
 * となり合うラスタのつなぎ目などの、細い隙間（値のないセル）を、まわりの値から補う計算。
 *  補う値は、GDAL の「Fill NoData」（逆距離加重）と同じ：左上・左下・右上・右下の4方向で、それぞれ一番近い値を探し、近いほど重く平均する。
 *  補うのは、両側に値のある所だけ。図郭の外側や、広い水面の縁へは広がらない。もとからある値は、書き換えない。
 */
import { NODATA_LIMIT } from '../io/dem-format.js';

/**
 * 表 z（幅 w。rows 行）の from〜to の行の隙間を補う → { rows：その行の値の並び（新しい表）, filled：補ったセルの数 }
 * width：補う隙間の幅の上限（セル）。前後に width 行ずつ余分に渡すと、全体を一度に計算したのと同じ結果になる
 */
export function fillGaps(z, w, rows, from, to, width) {
  const out = z.slice(from * w, to * w), has = (i, j) => i >= 0 && j >= 0 && i < w && j < rows && z[j * w + i] >= NODATA_LIMIT;
  /** その向きへ進んで、値のあるセルまで何歩か（limit 歩までに見つからなければ Infinity） */
  const reach = (i, j, di, dj, limit) => { for (let n = 1; n <= limit; n++) if (has(i + di * n, j + dj * n)) return n; return Infinity; };
  /** 向きと、その反対の向きの両方に値があり、間の隙間が width セル以内か */
  const isBetween = (i, j, di, dj) => { const n = reach(i, j, di, dj, width); return n <= width && reach(i, j, -di, -dj, width + 1 - n) <= width + 1 - n; };
  let filled = 0;
  for (let j = from; j < to; j++) {
    for (let i = 0, k = j * w; i < w; i++, k++) {
      if (z[k] >= NODATA_LIMIT) continue;
      if (!isBetween(i, j, 1, 0) && !isBetween(i, j, 0, 1) && !(isBetween(i, j, 1, 1) && isBetween(i, j, 1, -1))) continue;           // 斜めは、つなぎ目が十字に交わる所のため。片方の斜めだけなら、図郭の角なので補わない
      out[k - from * w] = weighted(z, w, rows, i, j, width);
      filled++;
    }
  }
  return { rows: out, filled };
}

/** (i, j) のまわりの、4方向の一番近い値の、逆距離加重の平均。探す範囲の見直し方も、GDAL と同じ */
function weighted(z, w, rows, i, j, width) {
  const near = [width + 1, width + 1, width + 1, width + 1], values = [0, 0, 0, 0];         // 左上（同じ行を含む）・左下・右上（同じ行を含む）・右下
  let farthest = width;
  const look = (side, column, step) => {
    for (let n = side % 2; n <= width; n++) {
      const row = j + (side % 2 ? n : -n);
      if (row < 0 || row >= rows) return;
      const value = z[row * w + column];
      if (value < NODATA_LIMIT) continue;
      const distance = Math.hypot(step, n);
      if (distance < near[side]) { near[side] = distance; values[side] = value; }
      return;
    }
  };
  for (let step = 0; step <= farthest; step++) {
    const left = Math.max(0, i - step), right = Math.min(w - 1, i + step);
    look(0, left, i - left);
    look(1, left, i - left);
    if (!step) continue;
    look(2, right, right - i);
    look(3, right, right - i);
    if (step % 4 === 0) farthest = Math.floor(Math.max(...near));
  }
  let sum = 0, weights = 0;
  near.forEach((distance, side) => { if (distance <= width) { sum += values[side] / distance; weights += 1 / distance; } });
  return sum / weights;
}
