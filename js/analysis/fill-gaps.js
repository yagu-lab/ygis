/**
 * となり合うラスタのつなぎ目などの、細い隙間（値のないセル）を、調べる計算と、まわりの値から補う計算。
 *  補う値は、GDAL の「Fill NoData」（逆距離加重）と同じ：左上・左下・右上・右下の4方向で、それぞれ一番近い値を探し、近いほど重く平均する。
 *  補うのは、両側に値のある所だけ。図郭の外側や、広い水面の縁へは広がらない。もとからある値は、書き換えない。
 */
import { NODATA_LIMIT } from '../io/dem-format.js';

/**
 * 幅 w の表の隙間を、上の行から順に調べるもの → { add(行の値の並び), end() }。
 * 値のないセルごとに、横か縦で、両側に値のある隙間の幅（狭い方）を、found(列, 行, 幅) で知らせる。widest（254 まで）セルより広い隙間は、数えない
 */
export function gapFinder(w, widest, found) {
  const tall = widest + 1, across = new Uint8Array(w * tall), last = new Int32Array(w).fill(-1);         // across：近くの行の、横の隙間の幅（なければ 0）、last：列ごとの、最後に値のあった行（なければ -1）
  let j = 0;
  /** 縦の隙間の一部にならないまま、離れた行の、横の隙間を知らせる */
  const flush = (row) => {
    const line = row % tall * w;
    for (let i = 0, k = line; i < w; i++, k++) if (across[k]) { found(i, row, across[k]); across[k] = 0; }
  };
  return {
    add(rows) {
      for (let at = 0; at < rows.length; at += w, j++) {
        if (j >= tall) flush(j - tall);
        for (let i = 0, line = j % tall * w, before = -1; i < w; i++) {
          if (!(rows[at + i] >= NODATA_LIMIT)) continue;
          const wide = i - before - 1, high = j - last[i] - 1;
          if (wide && before >= 0 && wide <= widest) across.fill(wide, line + before + 1, line + i);
          if (high && last[i] >= 0 && high <= widest) {
            for (let row = last[i] + 1; row < j; row++) {
              const k = row % tall * w + i;
              found(i, row, Math.min(high, across[k] || high));
              across[k] = 0;
            }
          }
          before = i;
          last[i] = j;
        }
      }
    },
    end() { for (let row = Math.max(0, j - tall); row < j; row++) flush(row); },
  };
}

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
