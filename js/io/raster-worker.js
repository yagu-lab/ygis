/**
 * ラスタ（.tif）を、レイヤとして読み込む Web Worker：画面を固めないよう、裏側で処理する。高さのデータ（DEM など）か、写真・図面の画像かは、中身から見分ける。
 *  受け取る：{ file, world（ワールドファイルの文字）, prj（.prj の文字）, asHeight（名前から、高さのデータと分かっているか）, maxSize（1辺のセル数の上限） }
 *  返す　　：{ dem か photo }。読めないときのエラーの印は、noPlace（位置の情報がないだけ）・needsWarp（投影変換をすれば使える）
 *  値のないセルは NODATA にそろえる。計算に使う値の表は、元データのまま間引かない。画面に描くための表だけ、広いときに平均して縮める。
 */
import { getCrs, isPlane, refusal } from '../core/crs.js';
import { ask, serve } from '../core/background.js';
import { Problem } from '../core/problem.js';
import { NODATA, NODATA_LIMIT, NODE_CELLS } from './dem-format.js';
import { heightRows, openRaster, reasonOf } from './raster-source.js';
import { readPhoto } from './read-photo.js';

const MAX_DRAWN = 64e6;      // 画面に描く表のセル数の上限（0.5m メッシュで約 1,600ha。グラフィック機能のメモリを使いすぎないため）
const MAX_KEPT = 400e6;      // 計算に使う表のセル数の上限（同じく約 1万ha。1つの表で 1.6GB）
const HISTOGRAM_BINS = 4096;
const PART_CELLS = 2e6;      // 1回に読む量の目安（セルの数）
const MOST_HANDS = 4;        // 手分けして読む人数の上限

serve(async (order, { report }) => {
  report('ファイルを確認しています', 0);
  const raster = await openRaster(order), epsg = planeOf(raster.crs);
  if (raster.grid.photo) {
    const photo = await preparePhoto(raster, epsg, report);
    return { value: { photo }, transfer: photo.chunks.map(({ bitmap }) => bitmap) };
  }
  const dem = await prepareDem(raster, epsg, order, report), tables = [dem.data, ...dem.drawn.levels.map((level) => level.data), ...dem.drawn.nodes.map((node) => node.range)];
  return { value: { dem }, transfer: [...new Set(tables.map(({ buffer }) => buffer))] };
}, reasonOf);

/** 座標系の判別結果 → 平面直角座標系の EPSG（情報がなければ null）。ほかの座標系のラスタは、そのままでは地図に重ねられない */
function planeOf(crs) {
  if (crs.other) throw new Problem(refusal(crs, 'QGIS などで、平面直角座標系に変換してください。'));
  if (!crs.degrees && (!crs.epsg || isPlane(crs.epsg))) return crs.epsg ?? null;
  throw Object.assign(new Problem(crs.degrees ? '座標の値が、緯度・経度のようです。' : `座標系が「${getCrs(crs.epsg).name}」です。`), { marks: { needsWarp: true } });
}

/** 写真：位置と、切り分けた画像 */
async function preparePhoto(raster, epsg, report) {
  const { place, grid } = raster, { w, h, step, width, height, chunks } = await readPhoto(raster, (ratio) => report('写真を読み込んでいます', 0.02 + 0.96 * ratio));
  const shrink = [grid.width / width * step, grid.height / height * step];      // 縮小版を使ったときは、画素がその分だけ大きい
  return { w, h, x0: place.x0, y0: place.y0, rx: place.rx * shrink[0], ry: place.ry * shrink[1], epsg, chunks, grid: { ...grid, step: Math.round(shrink[0]) } };
}

/** 高さのデータ：計算に使う元のままの値の表と、画面に描くための表（縮小版・区画ごとの範囲） */
async function prepareDem(raster, epsg, { maxSize, ...order }, report) {
  const { place, grid } = raster, { width, height } = grid, { step, data } = reserve(width, height), w = Math.ceil(width / step), h = Math.ceil(height / step);
  await readElevation(raster, order, data, step, report);

  report('表示を準備しています', 0.85);
  const stats = measure(data);
  if (!stats.count) throw new Problem('値の入ったセルがありません（すべて NoData です）。');
  let shrink = 1;
  while (Math.ceil(w / shrink) > maxSize || Math.ceil(h / shrink) > maxSize || (w / shrink) * (h / shrink) > MAX_DRAWN) shrink++;
  const top = shrink > 1 ? average(data, w, h, shrink) : { data, w, h }, levels = buildLevels(top.data, top.w, top.h);
  report('表示を準備しています', 0.95);
  const rx = place.rx * step, ry = place.ry * step;
  return {
    w, h, rx, ry, x0: place.x0, y0: place.y0, epsg, data, stats,
    drawn: { w: top.w, h: top.h, rx: rx * shrink, ry: ry * shrink, levels, nodes: buildNodes(top.data, top.w, top.h) },
    grid: { ...grid, step },
  };
}

/** 値の表の入れ物を用意する → { step（計算に使う値をまとめるセルの数。ふつうは 1＝元のまま）, data }。メモリが足りないときだけ、step×step セルの平均にする */
function reserve(width, height) {
  let step = 1;
  while (Math.ceil(width / step) * Math.ceil(height / step) > MAX_KEPT) step++;
  for (; ; step++) {
    const size = Math.ceil(width / step) * Math.ceil(height / step);
    try {
      return { step, data: new Float32Array(size).fill(NODATA) };
    } catch (error) {
      if (size < MAX_DRAWN) throw error;
    }
  }
}

/** 値の表を、size×size セルずつの平均に縮める */
function average(data, w, h, size) {
  const width = Math.ceil(w / size), height = Math.ceil(h / size), out = new Float32Array(width * height).fill(NODATA), sum = new Float64Array(width), count = new Uint32Array(width);
  for (let row = 0; row < h; row++) {
    for (let col = 0, at = row * w; col < w; col++, at++) {
      if (data[at] < NODATA_LIMIT) continue;
      const k = (col / size) | 0;
      sum[k] += data[at];
      count[k]++;
    }
    if ((row + 1) % size && row + 1 < h) continue;
    const line = ((row / size) | 0) * width;
    for (let k = 0; k < width; k++) if (count[k]) out[line + k] = sum[k] / count[k];
    sum.fill(0);
    count.fill(0);
  }
  return { data: out, w: width, h: height };
}

/** 値を帯状に読みながら、1枚の表 out に入れる。広いラスタは、rows-worker.js に手分けして読んでもらう。order：ファイル（openRaster と同じ）、step：何セルずつの平均にするか（1なら、元の値のまま） */
async function readElevation(raster, order, out, step, report) {
  const { w: width, h: height, block, read } = heightRows(raster), rows = Math.max(1, Math.round(PART_CELLS / width / block / step)) * block * step, bands = Math.ceil(height / rows), count = Math.min(MOST_HANDS, navigator.hardwareConcurrency - 1, bands);
  const hands = count > 1 && self.Worker ? Array.from({ length: count }, () => new Worker(new URL('./rows-worker.js', import.meta.url), { type: 'module' })) : [null];
  const progress = { onProgress() {}, signal: new AbortController().signal };
  let next = 0, done = 0;
  await Promise.all(hands.map(async (hand) => {
    while (next < bands) {
      const top = rows * next++, bottom = Math.min(height, top + rows), cells = await (hand ? ask(hand, { ...order, top, bottom }, progress, { keeps: true }) : read(top, bottom));
      out.set(step > 1 ? average(cells, width, bottom - top, step).data : cells, Math.ceil(width / step) * (top / step));
      report('値を読み込んでいます', 0.02 + 0.8 * (++done / bands));
    }
    hand?.terminate();
  }));
}

/** 最低・最高・平均と、上下2%を除いた範囲 */
function measure(data) {
  let min = Infinity, max = -Infinity, total = 0, count = 0;
  for (let k = 0; k < data.length; k++) {
    const z = data[k];
    if (z < NODATA_LIMIT) continue;
    if (z < min) min = z;
    if (z > max) max = z;
    total += z;
    count++;
  }
  const bins = new Uint32Array(HISTOGRAM_BINS), scale = (HISTOGRAM_BINS - 1) / (max - min || 1);
  for (let k = 0; k < data.length; k++) if (data[k] >= NODATA_LIMIT) bins[((data[k] - min) * scale) | 0]++;
  const percentile = (p) => {
    let seen = 0, i = 0;
    while (i < HISTOGRAM_BINS - 1 && (seen += bins[i]) < count * p) i++;
    return min + i / scale;
  };
  return { min, max, mean: total / count, count, low: percentile(0.02), high: percentile(0.98) };
}

/** 値のあるものの平均（1つもなければ NODATA） */
function meanOf(values) {
  const known = values.filter((z) => z >= NODATA_LIMIT);
  return known.length ? known.reduce((sum, z) => sum + z, 0) / known.length : NODATA;
}

/** 縮小した標高の表（1/2, 1/4, …）。引いて見たときのちらつきを防ぐ */
function buildLevels(data, w, h) {
  const levels = [{ data, w, h }];
  while (w > 1 || h > 1) {
    const src = levels.at(-1).data, wide = w, tall = h;
    w = Math.max(1, w >> 1);
    h = Math.max(1, h >> 1);
    const dst = new Float32Array(w * h);
    for (let j = 0; j < h; j++) {
      const a = 2 * j * wide, b = Math.min(2 * j + 1, tall - 1) * wide;
      for (let i = 0; i < w; i++) {
        const l = 2 * i, r = Math.min(l + 1, wide - 1), nw = src[a + l], ne = src[a + r], sw = src[b + l], se = src[b + r];
        dst[j * w + i] = nw >= NODATA_LIMIT && ne >= NODATA_LIMIT && sw >= NODATA_LIMIT && se >= NODATA_LIMIT ? (nw + ne + sw + se) / 4 : meanOf([nw, ne, sw, se]);
      }
    }
    levels.push({ data: dst, w, h });
  }
  return levels;
}

/**
 * 3D表示用の区画（NODE_CELLS セル四方から始めて、2倍ずつ大きくする）ごとの標高の範囲 [最低, 最高, …]。
 * 見えていない区画を描かないために使う。標高のない区画は [Infinity, -Infinity]
 */
function buildNodes(data, w, h) {
  let nx = Math.ceil((w + 0.5) / NODE_CELLS), ny = Math.ceil((h + 0.5) / NODE_CELLS);
  const base = new Float32Array(nx * ny * 2);
  for (let q = 0; q < ny; q++) {
    const j0 = Math.max(0, q * NODE_CELLS - 1), j1 = Math.min(h - 1, (q + 1) * NODE_CELLS);
    for (let p = 0; p < nx; p++) {
      const i0 = Math.max(0, p * NODE_CELLS - 1), i1 = Math.min(w - 1, (p + 1) * NODE_CELLS);
      let min = Infinity, max = -Infinity;
      for (let j = j0; j <= j1; j++) {
        for (let k = j * w + i0; k <= j * w + i1; k++) {
          const z = data[k];
          if (z < NODATA_LIMIT) continue;
          if (z < min) min = z;
          if (z > max) max = z;
        }
      }
      base.set([min, max], (q * nx + p) * 2);
    }
  }
  const nodes = [{ range: base, nx, ny }];
  while (nx > 1 || ny > 1) {
    const src = nodes.at(-1);
    nx = Math.ceil(nx / 2);
    ny = Math.ceil(ny / 2);
    const range = new Float32Array(nx * ny * 2);
    for (let k = 0; k < range.length; k += 2) range.set([Infinity, -Infinity], k);
    for (let q = 0; q < src.ny; q++) {
      for (let p = 0; p < src.nx; p++) {
        const from = (q * src.nx + p) * 2, to = ((q >> 1) * nx + (p >> 1)) * 2;
        range[to] = Math.min(range[to], src.range[from]);
        range[to + 1] = Math.max(range[to + 1], src.range[from + 1]);
      }
    }
    nodes.push({ range, nx, ny });
  }
  return nodes;
}
