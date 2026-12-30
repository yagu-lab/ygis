/**
 * ラスタ（.tif）を読み込む Web Worker：画面を固めないよう、裏側で処理する。高さのデータ（DEM など）か、写真・図面の画像かは、中身から見分ける。
 *  受け取る：{ file, world（ワールドファイルの文字）, prj（.prj の文字）, asHeight（名前から、高さのデータと分かっているか）, maxSize（1辺のセル数の上限） }
 *  返す　　：{ type: 'progress', text, ratio } → { type: 'done', dem か photo } または { type: 'error', message, noPlace（位置の情報がないだけか） }
 *  値のないセルは NODATA にそろえる。計算に使う値の表は、元データのまま間引かない。画面に描くための表だけ、広いときに平均して縮める。
 */
import '../../lib/geotiff.js';
import { detectFromGeoKeys, detectFromText, getCrs, isPlane, refusal } from '../core/crs.js';
import { explain, isMemoryError, Problem } from '../core/problem.js';
import { NODATA, NODATA_LIMIT, NODE_CELLS } from './dem-format.js';
import { isGray, isPhoto, readPhoto } from './read-photo.js';

const MAX_DRAWN = 64e6;      // 画面に描く表のセル数の上限（0.5m メッシュで約 1,600ha。グラフィック機能のメモリを使いすぎないため）
const MAX_KEPT = 400e6;      // 計算に使う表のセル数の上限（同じく約 1万ha。1つの表で 1.6GB）
const BAND_CELLS = 4e6;      // 1回に読む量の目安
const HISTOGRAM_BINS = 4096;

const progress = (text, ratio) => self.postMessage({ type: 'progress', text, ratio });

self.onmessage = async ({ data }) => {
  try {
    const { dem, photo } = await readRaster(data);
    const transfer = dem ? [...new Set([dem.data, ...dem.drawn.levels.map((l) => l.data), ...dem.drawn.nodes.map((n) => n.range)].map((table) => table.buffer))] : photo.chunks.map(({ bitmap }) => bitmap);
    self.postMessage({ type: 'done', dem, photo }, transfer);
  } catch (error) {
    self.postMessage({ type: 'error', message: reasonOf(error), noPlace: error instanceof NoPlaceError });
  }
};

/** 位置の情報（座標）が、ファイルにも .tfw にもない */
class NoPlaceError extends Problem {}

/** ライブラリの英語のエラーを、対処の分かる日本語にする */
function reasonOf(error) {
  if (isMemoryError(error)) return 'データが大きすぎて、メモリが足りません。必要な範囲に切り抜いてください。';
  if (/compression/i.test(error.message)) return 'この圧縮形式の GeoTIFF は読めません。圧縮なし・LZW・Deflate のどれかで保存し直してください。';
  return explain(error, 'GeoTIFF として読み取れません。壊れているか、対応していない形式の可能性があります。');
}

async function readRaster({ file, world, prj, asHeight, maxSize }) {
  progress('ファイルを確認しています', 0);
  const tiff = await self.GeoTIFF.fromBlob(file), image = await tiff.getImage(), photo = isPhoto(image, asHeight);
  if (photo && image.getBitsPerSample(0) === 16) throw new Problem('16 ビットの写真は読めません。8 ビット（Byte）で保存し直してください。');
  const keys = image.getGeoKeys();
  const place = locate(image, keys, world);
  let detected = detectFromGeoKeys(keys);
  if (prj && !detected.epsg && !detected.other) detected = detectFromText(prj);
  if (detected.epsg && !isPlane(detected.epsg)) detected = { other: `${getCrs(detected.epsg).name} EPSG:${detected.epsg}` };
  if (detected.other) throw new Problem(refusal(detected, 'QGIS などで、平面直角座標系に変換してください。'));
  const epsg = detected.epsg ?? null;
  return photo ? { photo: await preparePhoto(tiff, image, place, epsg) } : { dem: await prepareDem(image, place, epsg, maxSize) };
}

const TYPES = ['', 'UInt', 'Int', 'Float'];
const typeOf = (image) => `${TYPES[image.getSampleFormat(0)] ?? '型不明 '}${image.getBitsPerSample(0)}`;

/** 写真：位置と、切り分けた画像 */
async function preparePhoto(tiff, image, place, epsg) {
  const { w, h, step, width, height, chunks } = await readPhoto(tiff, image, place.bottomUp, (ratio) => progress('写真を読み込んでいます', 0.02 + 0.96 * ratio));
  const [fullWidth, fullHeight] = [image.getWidth(), image.getHeight()], shrink = [fullWidth / width * step, fullHeight / height * step];      // 縮小版を使ったときは、画素がその分だけ大きい
  return {
    w, h, x0: place.x0, y0: place.y0, rx: place.rx * shrink[0], ry: place.ry * shrink[1], epsg, chunks,
    grid: { width: fullWidth, height: fullHeight, rx: place.rx, ry: place.ry, step: Math.round(shrink[0]), bands: image.getSamplesPerPixel(), type: typeOf(image), gray: isGray(image) },
  };
}

/** 高さのデータ：計算に使う元のままの値の表と、画面に描くための表（縮小版・区画ごとの範囲） */
async function prepareDem(image, place, epsg, maxSize) {
  const width = image.getWidth(), height = image.getHeight();
  const { step, data } = reserve(width, height), w = Math.ceil(width / step), h = Math.ceil(height / step);
  await readElevation(image, data, { width, height, step, w, h, bottomUp: place.bottomUp });

  progress('表示を準備しています', 0.85);
  const stats = measure(data);
  if (!stats.count) throw new Problem('値の入ったセルがありません（すべて NoData です）。');
  let shrink = 1;
  while (Math.ceil(w / shrink) > maxSize || Math.ceil(h / shrink) > maxSize || (w / shrink) * (h / shrink) > MAX_DRAWN) shrink++;
  const top = shrink > 1 ? average(data, w, h, shrink) : { data, w, h }, levels = buildLevels(top.data, top.w, top.h);
  progress('表示を準備しています', 0.95);
  const rx = place.rx * step, ry = place.ry * step;
  return {
    w, h, rx, ry, x0: place.x0, y0: place.y0, epsg, data, stats,
    drawn: { w: top.w, h: top.h, rx: rx * shrink, ry: ry * shrink, levels, nodes: buildNodes(top.data, top.w, top.h) },
    grid: { width, height, rx: place.rx, ry: place.ry, step, type: typeOf(image) },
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

/** 位置情報 → { rx, ry（セルの大きさ m）, x0, y0（左上の角）, bottomUp（下の行から並んでいるか） }。QGIS と同じく、ファイルの中の情報を先に見て、なければワールドファイルを使う */
function locate(image, keys, world) {
  const { ModelTransformation: matrix, ModelPixelScale, ModelTiepoint } = image.fileDirectory;
  let rx, ry, x0, y0;
  if (!matrix && !(ModelPixelScale && ModelTiepoint)) {
    if (!world) throw new NoPlaceError('位置情報がない画像です。同じ名前のワールドファイル（.tfw）も一緒に選んでください。');
    const v = world.trim().split(/\s+/).map(Number);
    if (v.length < 6 || v.some((x) => !Number.isFinite(x))) throw new Problem('ワールドファイル（.tfw）の中身を読み取れませんでした。');
    if (v[1] || v[2]) throw new Problem('回転を含むワールドファイルには対応していません。');
    [rx, ry, x0, y0] = [v[0], v[3], v[4] - v[0] / 2, v[5] - v[3] / 2];
  } else {
    if (matrix && (matrix[1] || matrix[4])) throw new Problem('回転を含む GeoTIFF には対応していません。QGIS などで再投影してください。');
    [rx, ry] = image.getResolution();
    [x0, y0] = image.getOrigin();
    // 値がセルの中心の点を表す形式（PixelIsPoint）は、左上の角にそろえる
    if (keys?.GTRasterTypeGeoKey === 2) { x0 -= rx / 2; y0 -= ry / 2; }
  }
  if (!(rx > 0) || !ry) throw new Problem('セルの大きさ（解像度）を読み取れませんでした。');
  const bottomUp = ry > 0;
  return { rx, ry: Math.abs(ry), x0, y0: bottomUp ? y0 + ry * image.getHeight() : y0, bottomUp };
}

/** 値を帯状に読みながら、1枚の表 out に入れる */
async function readElevation(image, out, { width, height, step, w, h, bottomUp }) {
  const noData = image.getGDALNoData();
  const meta = image.getGDALMetadata(0) ?? {};
  const scale = Number(meta.SCALE ?? 1), offset = Number(meta.OFFSET ?? 0);
  const sum = new Float64Array(w), count = new Uint32Array(w);
  const block = image.getTileHeight();
  const band = Math.max(1, Math.round(BAND_CELLS / width / block)) * block;
  for (let top = 0; top < height; top += band) {
    progress('値を読み込んでいます', 0.02 + 0.8 * (top / height));
    const bottom = Math.min(height, top + band);
    const [cells] = await image.readRasters({ window: [0, top, width, bottom], samples: [0] });
    for (let row = top; row < bottom; row++) {
      const start = (row - top) * width;
      for (let col = 0; col < width; col++) {
        const raw = cells[start + col];
        const z = raw * scale + offset;
        if (raw === noData || !(z > NODATA_LIMIT && z < -NODATA_LIMIT)) continue;   // NoData・NaN・ありえない値を除く
        const k = (col / step) | 0;
        sum[k] += z;
        count[k]++;
      }
      if ((row + 1) % step && row + 1 < height) continue;
      const j = (row / step) | 0;
      const line = (bottomUp ? h - 1 - j : j) * w;
      for (let k = 0; k < w; k++) if (count[k]) out[line + k] = sum[k] / count[k];
      sum.fill(0);
      count.fill(0);
    }
  }
}

/** 最低・最高・平均と、上下2%を除いた範囲 */
function measure(data) {
  let min = Infinity, max = -Infinity, total = 0, count = 0;
  for (const z of data) {
    if (z < NODATA_LIMIT) continue;
    if (z < min) min = z;
    if (z > max) max = z;
    total += z;
    count++;
  }
  const bins = new Uint32Array(HISTOGRAM_BINS), scale = (HISTOGRAM_BINS - 1) / (max - min || 1);
  for (const z of data) if (z >= NODATA_LIMIT) bins[((z - min) * scale) | 0]++;
  const percentile = (p) => {
    let seen = 0, i = 0;
    while (i < HISTOGRAM_BINS - 1 && (seen += bins[i]) < count * p) i++;
    return min + i / scale;
  };
  return { min, max, mean: total / count, count, low: percentile(0.02), high: percentile(0.98) };
}

/** 縮小した標高の表（1/2, 1/4, …）。引いて見たときのちらつきを防ぐ */
function buildLevels(data, w, h) {
  const levels = [{ data, w, h }];
  while (w > 1 || h > 1) {
    const src = levels.at(-1).data, sw = w, sh = h;
    w = Math.max(1, w >> 1);
    h = Math.max(1, h >> 1);
    const dst = new Float32Array(w * h);
    for (let j = 0; j < h; j++) {
      const a = 2 * j * sw, b = Math.min(2 * j + 1, sh - 1) * sw;
      for (let i = 0; i < w; i++) {
        const l = 2 * i, r = Math.min(l + 1, sw - 1);
        let total = 0, n = 0;
        for (const z of [src[a + l], src[a + r], src[b + l], src[b + r]]) if (z >= NODATA_LIMIT) { total += z; n++; }
        dst[j * w + i] = n ? total / n : NODATA;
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
