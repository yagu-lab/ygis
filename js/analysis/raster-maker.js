/**
 * ラスタから新しいラスタを作る Web Worker（投影変換・モザイク・マスクで抽出・陰影図・傾斜・ラスタ演算）。頼む側は js/processing/raster-job.js。
 *  もとのラスタを上から少しずつ読み、計算した所から圧縮して書き出すので、広いラスタでも、全体をメモリに載せない。
 *  受け取る：{ task（下の TASKS の名前）, inputs（もとのラスタの一覧）, out（出力の升目と型。io/geotiff-writer.js の grid）, ほかは仕事ごとの設定 }
 *   inputs = [{ x0, y0, rx, ry, w, h, epsg, isPhoto, empty（「データなし」とみなす値。なければ null）, file・world・prj（ファイルから読むとき。なければ、値の並びを頼む側に尋ねる） }]
 *  返す　　：{ file（GeoTIFF の Blob）, count（値のあるセルの数）, ほかは仕事ごとの結果 }
 */
import '../../lib/proj4.js';
import { serve } from '../core/background.js';
import { Problem } from '../core/problem.js';
import { NODATA, NODATA_LIMIT } from '../io/dem-format.js';
import { GeoTiffWriter } from '../io/geotiff-writer.js';
import { heightRows, openRaster, photoRows, reasonOf, relativesOf, RowWindow } from '../io/raster-source.js';
import { cellsIn, withBoxes } from './cells-in.js';
import { fillGaps, gapFinder } from './fill-gaps.js';
import { degreesOf, rise } from './horn.js';
import { compileCells } from './raster-formula.js';
import { emptyRows, Resampled } from './resample.js';

const OUT_CELLS = 1e6;                 // 1回に計算するセルの数の目安

/** ファイルを調べた結果のうち、頼んだ側に渡すもの（まだ開いていないファイルを、道具の入力にするとき） */
async function look({ files }, { report }) {
  const found = [];
  for (const [i, { name, ...order }] of files.entries()) {
    report(`ファイルを確認しています（${i + 1}/${files.length}）`, i / files.length);
    try {
      const { place, crs, grid } = await openRaster(order);
      found.push({ place, crs, grid });
    } catch (error) {
      throw new Problem(`${name}：${reasonOf(error)}`);
    }
  }
  return { value: found };
}

/** もとのラスタを、行ごとに読めるようにする */
async function open(input, index, ask) {
  const { x0, y0, rx, ry, w, h, epsg, isPhoto, empty, file } = input;
  let source = { w, h, read: (top, bottom) => ask({ index, top, bottom }) };
  if (file) {
    const raster = await openRaster({ ...input, asHeight: !isPhoto });
    source = isPhoto ? photoRows(raster.image, (await relativesOf(raster.tiff, raster.image)).masks, raster.place.bottomUp) : heightRows(raster);
  }
  return { x0, y0, rx, ry, w, h, epsg, bands: isPhoto ? 4 : 1, rows: new RowWindow(empty === null ? source : { ...source, read: async (top, bottom) => (await source.read(top, bottom)).map((z) => (z === empty ? NODATA : z)) }) };
}

/** 値の並びを、出力の型に合わせる → { values, count（値のあるセルの数） } */
function pack(rows, { type, noData, bands }) {
  let count = 0;
  if (bands === 4) {
    for (let k = 3; k < rows.length; k += 4) if (rows[k]) count++;
    return { values: rows, count };
  }
  const values = type === 'Byte' ? new Uint8Array(rows.length) : new Float32Array(rows.length);
  for (let k = 0; k < rows.length; k++) {
    if (!(rows[k] >= NODATA_LIMIT)) { values[k] = noData; continue; }
    values[k] = type === 'Byte' ? Math.max(0, Math.min(255, Math.floor(rows[k] + 0.5))) : rows[k];
    count++;
  }
  return { values, count };
}

/** 出力を、上の帯から順に作って書き出す。make(上の行, 下の行) → その行の値の並び */
async function write(out, text, report, make) {
  const writer = new GeoTiffWriter(out), step = Math.max(1, Math.round(OUT_CELLS / out.w));
  let count = 0;
  for (let top = 0; top < out.h; top += step) {
    report(text, top / out.h);
    const packed = pack(await make(top, Math.min(out.h, top + step)), out);
    count += packed.count;
    await writer.add(packed.values);
  }
  if (!count) throw new Problem('結果が、すべて「データなし」になりました。入力のデータと、設定を確かめてください。');
  return { file: await writer.finish(), count };
}

/** 陰影図と傾斜の1行ずつの計算：端や「データなし」の隣では、同じ列か行の、内側の2セルの傾きを延ばして補う。valueOf(東向きの傾き, 南向きの傾き) → 値 */
async function byNeighbors([{ rows, w, h, rx, ry }], out, text, report, valueOf) {
  return write(out, text, report, async (top, bottom) => {
    const { data: z, top: start } = await rows.need(top - 1, bottom + 1), made = new Float32Array((bottom - top) * w).fill(NODATA), near = new Float64Array(9);
    for (let j = top, at = 0; j < bottom; j++) {
      for (let i = 0, k = (j - start) * w; i < w; i++, k++, at++) {
        const own = z[k];
        if (own < NODATA_LIMIT) continue;
        let isWhole = i > 0 && j > 0 && i < w - 1 && j < h - 1;
        if (isWhole) {
          for (let n = 0; n < 9; n++) { near[n] = z[k + (Math.floor(n / 3) - 1) * w + n % 3 - 1]; if (near[n] < NODATA_LIMIT) isWhole = false; }
        }
        if (!isWhole) {
          const cell = (di, dj) => (i + di < 0 || i + di >= w || j + dj < 0 || j + dj >= h ? NODATA : z[k + dj * w + di]), beyond = (near, far) => (near >= NODATA_LIMIT && far >= NODATA_LIMIT ? 2 * near - far : NODATA);
          for (let n = 0; n < 9; n++) {
            const di = n % 3 - 1, dj = Math.floor(n / 3) - 1;
            near[n] = [cell(di, dj), dj ? beyond(cell(di, 0), cell(di, -dj)) : NODATA, di ? beyond(cell(0, dj), cell(-di, dj)) : NODATA, beyond(own, cell(-di, -dj))].find((value) => value >= NODATA_LIMIT) ?? own;
          }
        }
        const [a, b, c, d, , f, g, below, m] = near;
        made[at] = valueOf(rise(a, d, g, c, f, m, rx), rise(a, b, c, g, below, m, ry));
      }
    }
    return made;
  });
}

/** いくつものラスタを、1枚の升目 out に並べて、行ごとに読めるようにする。sources は、前のものほど優先 */
function joinedRows({ sources, out, isSmooth }) {
  const placed = sources.map((source) => new Resampled(source, out, { from: out.epsg, to: out.epsg, isSmooth })).reverse();       // 下のものから書き、重なる所は、上のもので書きかえる
  return new RowWindow({ w: out.w, h: out.h, async read(top, bottom) {
    const rows = emptyRows((bottom - top) * out.w, 1);
    for (const each of placed) {
      await each.lay(rows, top, bottom);
      if (each.last <= bottom) each.source.rows.data = null;           // 使い終わったファイルの分は、すぐに手放す
    }
    return rows;
  } });
}

const TASKS = {
  /** 投影変換と、エクスポート（升目がそろっていれば、値をそのまま写す） */
  async warp({ sources: [source], out, isSmooth }, report) {
    const placed = new Resampled(source, out, { from: source.epsg, to: out.epsg, isSmooth });
    return write(out, 'ラスタを作っています', report, async (top, bottom) => {
      const rows = emptyRows((bottom - top) * out.w, out.bands);
      await placed.lay(rows, top, bottom);
      return rows;
    });
  },

  /** 新規ラスタモザイク。gap：補う隙間の幅（セル） → filled：補ったセルの数 */
  async mosaic({ out, gap, ...order }, report) {
    const joined = joinedRows({ out, ...order });
    let filled = 0;
    const made = await write(out, '1枚につなげています', report, async (top, bottom) => {
      const { data, top: start } = await joined.need(top - gap, bottom + gap);
      if (!gap) return data.subarray((top - start) * out.w, (bottom - start) * out.w);
      const result = fillGaps(data, out.w, data.length / out.w, top - start, bottom - start, gap);
      filled += result.filled;
      return result.rows;
    });
    return { ...made, filled };
  },

  /** モザイクの隙間を調べる。widest：調べる幅の上限（セル）、bins：結果の略図の、縦横の大きさの上限 → { widest：一番広い隙間（なければ 0）, size（略図の1升が、何セル分か）, w, h（略図の升目の数）, widths（升目ごとの、一番広い隙間） } */
  async gaps({ out, widest, bins, ...order }, report) {
    const joined = joinedRows({ out, isSmooth: false, ...order }), size = Math.max(1, out.w / bins[0], out.h / bins[1]), [w, h] = [out.w, out.h].map((count) => Math.ceil(count / size)), widths = new Uint8Array(w * h), step = Math.max(1, Math.round(OUT_CELLS / out.w));
    const finder = gapFinder(out.w, widest, (i, j, width) => { const k = Math.floor(j / size) * w + Math.floor(i / size); if (width > widths[k]) widths[k] = width; });
    for (let top = 0; top < out.h; top += step) {
      report('隙間を調べています', top / out.h);
      const bottom = Math.min(out.h, top + step), { data, top: start } = await joined.need(top, bottom);
      finder.add(data.subarray((top - start) * out.w, (bottom - start) * out.w));
    }
    finder.end();
    return { widest: widths.reduce((most, width) => Math.max(most, width), 0), size, w, h, widths };
  },

  /** マスクで抽出。areas：面の一覧（ラスタの座標系）、isInside：内側を残すか（false なら外側） */
  async mask({ sources: [source], out, areas, isInside }, report) {
    const placed = new Resampled(source, out, { from: out.epsg, to: out.epsg, isSmooth: false }), polygons = withBoxes(areas);
    return write(out, '切り抜いています', report, async (top, bottom) => {
      const rows = emptyRows((bottom - top) * out.w, out.bands), inside = cellsIn(polygons, out, { top, bottom });
      await placed.lay(rows, top, bottom);
      inside.forEach((isIn, k) => { if (!isIn === isInside) { if (out.bands === 4) rows.fill(0, k * 4, k * 4 + 4); else rows[k] = NODATA; } });
      return rows;
    });
  },

  /** 陰影図。azimuth：光の来る方角（北から時計回り・度）、altitude：光の高さ（度）、stretch：高さの強調 → 1〜255（0 は「データなし」のために空けておく。GDAL と同じ） */
  shade({ sources, out, azimuth, altitude, stretch }, report) {
    const [from, up] = [azimuth, altitude].map((degree) => degree * Math.PI / 180), light = Math.sin(up), [toEast, toNorth] = [Math.sin(from), Math.cos(from)].map((part) => part * Math.cos(up) * stretch);
    return byNeighbors(sources, out, '陰影図を作っています', report, (east, south) => 1 + Math.max(0, 254 * (light - east * toEast + south * toNorth) / Math.sqrt(1 + stretch * stretch * (east * east + south * south))));
  },

  /** 傾斜。isPercent：度ではなく、％で表すか */
  slope({ sources, out, isPercent }, report) {
    return byNeighbors(sources, out, '傾斜を計算しています', report, isPercent ? (east, south) => 100 * Math.hypot(east, south) : degreesOf);
  },

  /** ラスタ演算。formula：式、names：sources の名前、smooths：それぞれ、なめらかに補間してよいか → lost：答えが小さすぎて「データなし」になったセルの数 */
  async calculate({ sources, out, formula, names, smooths }, report) {
    const { run } = compileCells(formula, names), placed = sources.map((source, i) => new Resampled(source, out, { from: out.epsg, to: out.epsg, isSmooth: smooths[i] }));
    let lost = 0;
    const made = await write(out, '計算しています', report, async (top, bottom) => {
      const count = (bottom - top) * out.w, tables = new Map(), missing = new Uint8Array(count);
      for (const [n, each] of placed.entries()) {
        const rows = emptyRows(count, 1), values = new Float64Array(count);
        await each.lay(rows, top, bottom);
        for (let k = 0; k < count; k++) if (rows[k] < NODATA_LIMIT) { values[k] = NaN; missing[k] = 1; } else values[k] = rows[k];
        tables.set(n, values);
      }
      const answer = run(tables, count), rows = new Float32Array(count).fill(NODATA);
      for (let k = 0; k < count; k++) {
        if (missing[k] || !Number.isFinite(answer[k])) continue;
        if (answer[k] < NODATA_LIMIT) lost++; else rows[k] = answer[k];
      }
      return rows;
    });
    return { ...made, lost };
  },
};

serve(async ({ task, inputs, ...order }, { report, ask }) => {
  if (task === 'look') return look(order, { report });
  const sources = [];
  for (const [index, input] of inputs.entries()) sources.push(await open(input, index, ask));
  return { value: await TASKS[task]({ ...order, sources }, report) };
}, reasonOf);
