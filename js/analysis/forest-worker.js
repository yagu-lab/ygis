/**
 * 測量の抜けの穴さがしと、天然林と人工林の見分け（forest.js から頼まれる）。
 *  人工林（スギ・ヒノキ）は、とがった小さな樹冠が細かく並び、てっぺんの高さがそろっていて、まわりより高い。
 *  天然林（里山林・広葉樹）は、大きく丸い、いびつな樹冠が不ぞろいに並び、やや低い。この違いを、まわり数 m ごとに点数にする。
 *  点数の重みは、兵庫県の実測データ（sample/sample_dcm.tif）で、見た目に明らかな天然林と人工林がよく分かれるように決めた。
 *
 *  受け取る：{ w, h, rx, ry } → { strip（帯の値）, from（帯の最初の行）, top, bottom（数える行の範囲） } をくり返す → {}（終わり）
 *  返す　　：{ block（帯の行数の単位）, margin（帯の前後に要る行数） } → { at（穴のセルの番号）, rise（埋める高さ m） } をくり返す → 見分けの結果（forest.js の species）
 */
import { NODATA_LIMIT } from '../io/dem-format.js';

const CELL = 0.5;                 // 調べるときのセルの大きさ m（これより細かいデータは、まとめる）
const BLOCK = 2;                  // 点数を付ける単位 m
const TREE = 3;                   // これより低い所は、木とみなさない m
const PIT = 2.5;                  // まわりよりこれだけ低い1セルだけの穴は、測量の抜けとみなして埋める m
const LEAF = 0.5, CROWN = 1, STAND = 3;     // 高さをならす広さ m：枝先・樹冠・まわりの木々
const REACH = 4;                  // 特徴をまとめる広さ m
const BINS = 1000, BIN = 0.1;     // てっぺんの高さの分布（0.1m ごと）
/** 点数（正なら人工林らしい）の重み。どの特徴も、割合の対数で表す */
const WEIGHTS = { tall: 5, grain: 1.8, density: 0.85, spread: -0.9, bump: -1, base: -5.8 };
const SURE = 3;                   // 点数の上限（これを超えると、もう確か）

const clamp = (value, low, high) => Math.max(low, Math.min(high, value));
let grid, sums, tops;

self.onmessage = ({ data }) => {
  if (data.strip) {
    const pits = addStrip(data);
    self.postMessage(pits, [pits.at.buffer, pits.rise.buffer]);
  } else if (data.w) self.postMessage(prepare(data));
  else {
    const result = conclude();
    self.postMessage(result, [result.data.buffer]);
  }
};

/** 調べる細かさを決め、集計の表を用意する */
function prepare({ w, h, rx, ry }) {
  const cell = Math.max(rx, ry), shrink = Math.max(1, Math.round(CELL / cell)), size = cell * shrink, block = Math.max(1, Math.round(BLOCK / size));
  const step = block * shrink, columns = Math.ceil(w / step), rows = Math.ceil(h / step);
  grid = { w, h, rx, ry, shrink, size, block, step, columns, rows };
  sums = Object.fromEntries(['trees', 'fine', 'coarse', 'tops', 'height', 'square'].map((name) => [name, new Float32Array(columns * rows)]));
  tops = new Uint32Array(BINS);
  return { block: step, margin: (Math.ceil(3 * STAND / size) + 2) * shrink };
}

/** 帯の中の、木の高さの細かな起伏と、木のてっぺんを、BLOCK ごとに集計する → 見つけた穴 */
function addStrip({ strip, from, top, bottom }) {
  const { w: fullWidth, shrink, size, block, columns } = grid;
  const pits = fillPits(strip, fullWidth, from, top, bottom), { z, w, h } = shrinkStrip(strip, fullWidth, shrink);
  const leaf = blur(z, w, h, LEAF / size), crown = blur(z, w, h, CROWN / size), stand = blur(z, w, h, STAND / size);
  const first = (top - from) / shrink, last = Math.min(h, Math.ceil((bottom - from) / shrink)), offset = from / shrink, near = Math.max(1, Math.round(1 / size));
  for (let j = first; j < last; j++) {
    const line = Math.floor((j + offset) / block) * columns;
    for (let i = 0; i < w; i++) {
      const at = j * w + i, k = line + Math.floor(i / block);
      if (z[at] > TREE) {
        sums.trees[k]++;
        sums.fine[k] += Math.abs(leaf[at] - crown[at]);
        sums.coarse[k] += Math.abs(crown[at] - stand[at]);
      }
      if (leaf[at] <= TREE || !isTop(leaf, w, h, i, j, near)) continue;
      sums.tops[k]++;
      sums.height[k] += leaf[at];
      sums.square[k] += leaf[at] ** 2;
      tops[Math.min(BINS - 1, Math.floor(leaf[at] / BIN))]++;
    }
  }
  return pits;
}

/** 値のない所と 0 より低い所は 0 とし、size×size セルずつの平均にまとめる */
function shrinkStrip(strip, fullWidth, size) {
  const fullHeight = strip.length / fullWidth, w = Math.ceil(fullWidth / size), h = Math.ceil(fullHeight / size), z = new Float32Array(w * h);
  for (let j = 0; j < fullHeight; j++) {
    for (let i = 0; i < fullWidth; i++) {
      const value = strip[j * fullWidth + i];
      if (value > 0 && value < -NODATA_LIMIT) z[Math.floor(j / size) * w + Math.floor(i / size)] += value / size ** 2;
    }
  }
  return { z, w, h };
}

/** 1セルだけ落ち込んだ穴を、まわりの真ん中の値で埋める（z を書き換える） → 帯のうち、top〜bottom の行にある穴 */
function fillPits(z, w, from, top, bottom) {
  const h = z.length / w, at = [], fill = [], around = new Float32Array(9);
  for (let j = 0; j < h; j++) {
    for (let i = 0; i < w; i++) {
      const own = z[j * w + i];
      if (own < NODATA_LIMIT) continue;
      let highest = own;
      for (let k = 0; k < 9; k++) highest = Math.max(highest, around[k] = z[clamp(j + Math.floor(k / 3) - 1, 0, h - 1) * w + clamp(i + k % 3 - 1, 0, w - 1)]);
      if (highest - own <= PIT) continue;
      const middle = around.sort()[4];
      if (middle - own <= PIT) continue;
      at.push(j * w + i);
      fill.push(middle);
    }
  }
  const rise = at.map((cell, k) => fill[k] - z[cell]), isMine = (cell) => cell >= (top - from) * w && cell < (bottom - from) * w;
  at.forEach((cell, k) => { z[cell] = fill[k]; });
  return { at: Uint32Array.from(at.filter(isMine), (cell) => cell + from * w), rise: Float32Array.from(rise.filter((_, k) => isMine(at[k]))) };
}

/** なめらかにならす（ガウスの重み。sigma はセルの数） */
function blur(z, w, h, sigma) {
  const reach = Math.max(1, Math.ceil(sigma * 3)), weights = Array.from({ length: reach * 2 + 1 }, (_, k) => Math.exp(-((k - reach) ** 2) / (2 * sigma ** 2))), total = weights.reduce((a, b) => a + b);
  const kernel = new Float32Array(weights.map((v) => v / total)), across = new Float32Array(w * h), out = new Float32Array(w * h);
  for (let j = 0; j < h; j++) {
    for (let i = 0; i < w; i++) {
      let sum = 0;
      const inside = i >= reach && i < w - reach;
      for (let k = -reach; k <= reach; k++) sum += kernel[k + reach] * z[j * w + (inside ? i + k : clamp(i + k, 0, w - 1))];
      across[j * w + i] = sum;
    }
  }
  for (let j = 0; j < h; j++) {
    for (let k = -reach; k <= reach; k++) {
      const weight = kernel[k + reach], line = clamp(j + k, 0, h - 1) * w;
      for (let i = 0; i < w; i++) out[j * w + i] += weight * across[line + i];
    }
  }
  return out;
}

/** 木のてっぺんか（まわり near セルの中で、一番高いか） */
function isTop(z, w, h, i, j, near) {
  const own = z[j * w + i];
  for (let q = Math.max(0, j - near); q <= Math.min(h - 1, j + near); q++) {
    for (let p = Math.max(0, i - near); p <= Math.min(w - 1, i + near); p++) {
      const other = z[q * w + p], isEarlier = q < j || (q === j && p < i);     // 同じ高さが並ぶときは、最初の1つだけを数える
      if (isEarlier ? other >= own : other > own) return false;
    }
  }
  return true;
}

/** 集計から、点数の表を作る */
function conclude() {
  const { rx, ry, size, block, step, columns: w, rows: h } = grid, sigma = REACH / (block * size), at = Object.fromEntries(Object.entries(sums).map(([name, table]) => [name, blur(table, w, h, sigma)]));
  const usual = usualHeight(), score = new Float32Array(w * h), weight = new Float32Array(w * h), least = 1e-3;
  for (let k = 0; k < w * h; k++) {
    const trees = at.trees[k], count = at.tops[k];
    if (trees < least || count < 1e-6) continue;
    const height = Math.max(1, at.height[k] / count), spread = Math.sqrt(Math.max(0.01, at.square[k] / count - (at.height[k] / count) ** 2));
    const fine = Math.max(least, at.fine[k] / trees), coarse = Math.max(least, at.coarse[k] / trees);
    const points = WEIGHTS.base
      + WEIGHTS.tall * clamp(Math.log(height / usual), -0.45, 0.15)                 // まわりの森と比べた高さ（若い人工林や、低い山の天然林でも偏らないよう、効き目を抑える）
      + WEIGHTS.grain * Math.log(fine / coarse)                                     // 樹冠の小ささ・とがり方
      + WEIGHTS.density * Math.log(Math.max(10, count / trees / size ** 2 * 1e4))   // 1ha あたりの、てっぺんの数
      + WEIGHTS.spread * Math.log(spread)                                           // てっぺんの高さのばらつき m
      + WEIGHTS.bump * Math.log(coarse / height);                                   // 木々のでこぼこの大きさ
    weight[k] = trees;
    score[k] = clamp(points, -SURE, SURE) * trees;
  }
  const smooth = blur(score, w, h, sigma), total = blur(weight, w, h, sigma), data = new Uint8Array(w * h);
  for (let k = 0; k < w * h; k++) data[k] = Math.round(255 / (1 + Math.exp(-(total[k] < least ? 0 : smooth[k] / total[k]))));
  return { data, w, h, width: w * step * rx, height: h * step * ry };
}

/** この森の、ふつうの木の高さ（てっぺんの高さの、真ん中の値 m） */
function usualHeight() {
  const half = tops.reduce((a, b) => a + b, 0) / 2;
  let seen = 0, bin = 0;
  while (bin < BINS - 1 && (seen += tops[bin]) < half) bin++;
  return Math.max(1, (bin + 0.5) * BIN);
}
