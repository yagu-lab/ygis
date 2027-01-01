/**
 * ラスタ（.tif）のファイルを調べて、上の行から少しずつ読む（Web Worker の中で使う。読み込み用の raster-worker.js と、解析・変換用の raster-maker.js で共通）。
 *  どのファイルも、左上から右・下へ向かう並びで、値のないセルは NODATA（写真は、不透明度 0）にそろえて渡す。
 */
import '../../lib/geotiff.js';
import { detectFromGeoKeys, detectFromText, looksLonLat } from '../core/crs.js';
import { isMemoryError, explain, Problem } from '../core/problem.js';
import { NODATA, NODATA_LIMIT } from './dem-format.js';
import { canReadBlocks, eachBlock } from './tiff-blocks.js';

const PALETTE = 3, RGB = 2, ALPHA = [1, 2];                      // TIFF の番号：色の番号の画像、赤・緑・青の画像、4つ目の値が透明度
const REDUCED = 1, MASK = 4;                                     // TIFF の番号：縮小版、写真のある所を示す表
export const BAND_CELLS = 4e6;                                   // 1回に読む量の目安（セルの数）
const FORMATS = ['', 'UInt', 'Int', 'Float'];

/** 白黒の濃淡だけの画像か */
const isGray = (image) => image.getSamplesPerPixel() === 1 && image.fileDirectory.PhotometricInterpretation !== PALETTE;

/** 色の画像か（値が高さではなく、色の番号や濃さか）。asHeight：名前から、高さのデータと分かっているか */
function isPhoto(image, asHeight) {
  const bands = image.getSamplesPerPixel(), bits = image.getBitsPerSample(0), palette = image.fileDirectory.PhotometricInterpretation === PALETTE;
  return (bands >= 3 && bits <= 16 && image.getSampleFormat(0) === 1) || (!asHeight && image.getSampleFormat(0) === 1 && (palette || bits <= 8));
}

/** ライブラリの英語のエラーを、対処の分かる日本語にする */
export function reasonOf(error) {
  if (isMemoryError(error)) return 'データが大きすぎて、メモリが足りません。必要な範囲に切り抜いてください。';
  if (/compression/i.test(error.message)) return 'この圧縮形式の GeoTIFF は読めません。圧縮なし・LZW・Deflate のどれかで保存し直してください。';
  return explain(error, 'GeoTIFF として読み取れません。壊れているか、対応していない形式の可能性があります。');
}

/** 位置情報 → { rx, ry（セルの大きさ）, x0, y0（左上の角）, bottomUp（下の行から並んでいるか） }。QGIS と同じく、ファイルの中の情報を先に見て、なければワールドファイルを使う */
function locate(image, keys, world) {
  const { ModelTransformation: matrix, ModelPixelScale, ModelTiepoint } = image.fileDirectory;
  let rx, ry, x0, y0;
  if (!matrix && !(ModelPixelScale && ModelTiepoint)) {
    if (!world) throw Object.assign(new Problem('位置情報がない画像です。同じ名前のワールドファイル（.tfw）も一緒に選んでください。'), { marks: { noPlace: true } });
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

/**
 * ファイルを調べる（値は、まだ読まない）。{ file, world（ワールドファイルの文字）, prj（.prj の文字）, asHeight（名前から、写真ではないと分かっているか） }
 * → { tiff, image, place（locate の結果）, crs（座標系の判別結果 { epsg } か { other, … } か {}。core/crs.js）,
 *     grid: { width, height, rx, ry, type（値の型）, noData（ファイルに書かれた、値なしの印。なければ null）, photo（写真か）, bands, gray（白黒の画像か） } }
 */
export async function openRaster({ file, world, prj, asHeight }) {
  const tiff = await self.GeoTIFF.fromBlob(file), image = await tiff.getImage(), photo = isPhoto(image, asHeight), bits = image.getBitsPerSample(0);
  if (photo && bits === 16) throw new Problem('16 ビットの写真は読めません。8 ビット（Byte）で保存し直してください。');
  const keys = image.getGeoKeys(), place = locate(image, keys, world), width = image.getWidth(), height = image.getHeight();
  let crs = detectFromGeoKeys(keys);
  if (prj && !crs.epsg && !crs.other) crs = detectFromText(prj);
  if (!crs.epsg && !crs.other && looksLonLat([place.x0, place.y0 - height * place.ry, place.x0 + width * place.rx, place.y0])) crs = { degrees: true };
  return {
    tiff, image, place, crs,
    grid: { width, height, rx: place.rx, ry: place.ry, type: `${FORMATS[image.getSampleFormat(0)] ?? '型不明 '}${bits}`, noData: image.getGDALNoData(), photo, bands: image.getSamplesPerPixel(), gray: isGray(image) },
  };
}

// ---- 行を読む ----

/**
 * ラスタの行を、上から順に読む窓。読んだ所を少しだけ手元に残しておき、次に要る行だけを読み足す。
 * source = { w, h, bands（1セルの値の数）, block（まとめて読むと速い行の数）, read(上の行, 下の行) → 値の並び }
 */
export class RowWindow {
  top = 0;
  bottom = 0;
  data = null;

  constructor({ w, h, bands = 1, block = 1, read }) {
    Object.assign(this, { w, h, bands, block, read, step: Math.max(1, Math.round(BAND_CELLS / w / block)) * block });
  }

  /** top〜bottom（この行は含まない）の行を用意する → { data, top, w }（data は top 行目から始まる） */
  async need(top, bottom) {
    const from = Math.max(0, Math.min(this.h - 1, top)), to = Math.min(this.h, Math.max(from + 1, bottom)), { w, bands, step } = this, width = w * bands;
    if (this.data && from >= this.top && to <= this.bottom) return this;
    const isNext = !!this.data && from >= this.top && from < this.bottom, start = isNext ? this.bottom : from, end = Math.min(this.h, Math.ceil(to / step) * step);
    this.data = isNext ? this.data.slice((from - this.top) * width) : null;                     // 残す分だけを持って、読む前に、古い表を手放す
    const more = await this.read(start, end);
    if (isNext) {
      const joined = new more.constructor((end - from) * width);
      joined.set(this.data);
      joined.set(more, (start - from) * width);
      this.data = joined;
    } else this.data = more;
    this.top = from;
    this.bottom = end;
    return this;
  }
}

/** 下の行から並んだファイルなら、行の並びを逆さにする */
function upright(rows, width, bottomUp) {
  if (!bottomUp) return rows;
  const out = new rows.constructor(rows.length);
  for (let at = 0; at < rows.length; at += width) out.set(rows.subarray(at, at + width), rows.length - at - width);
  return out;
}
/** 上から top〜bottom の行の、ファイルの中での場所 */
const windowOf = ({ grid: { width, height }, place: { bottomUp } }, top, bottom) => (bottomUp ? [0, height - bottom, width, height - top] : [0, top, width, bottom]);

/** 数値のラスタの行を読むもの（RowWindow の source） */
export function heightRows(raster) {
  const { image, grid: { width, height, type, noData }, place: { bottomUp } } = raster, isDirect = canReadBlocks(image, type), meta = image.getGDALMetadata(0) ?? {}, scale = Number(meta.SCALE ?? 1), offset = Number(meta.OFFSET ?? 0);
  return {
    w: width, h: height, block: bottomUp ? 1 : image.getTileHeight(),
    async read(top, bottom) {
      const window = windowOf(raster, top, bottom), [, first, , last] = window, out = new Float32Array((last - first) * width);
      const put = (cells, from, every, count, row, col) => {
        const at = (bottomUp ? last - 1 - row : row - first) * width + col;
        if (!cells) { out.fill(noData === null ? offset : NODATA, at, at + count); return; }
        for (let i = 0, k = from; i < count; i++, k += every) {
          const raw = cells[k], z = raw * scale + offset;
          out[at + i] = raw === noData || !(z > NODATA_LIMIT && z < -NODATA_LIMIT) ? NODATA : z;           // NoData・NaN・ありえない値を除く
        }
      };
      if (isDirect) await eachBlock(image, type, first, last, put); else {
        const [cells] = await image.readRasters({ window, samples: [0] });
        for (let row = first; row < last; row++) put(cells, (row - first) * width, 1, width, row, 0);
      }
      return out;
    },
  };
}

/** ファイルの中の、同じ写真の縮小版と、写真のある所を示す表 */
export async function relativesOf(tiff, main) {
  const reduced = [], masks = [], count = await tiff.getImageCount();
  for (let i = 1; i < count; i++) {
    const image = await tiff.getImage(i), type = image.fileDirectory.NewSubfileType ?? 0;
    if (type & MASK) masks.push(image); else if (type & REDUCED && image.getSamplesPerPixel() === main.getSamplesPerPixel()) reduced.push(image);
  }
  return { reduced, masks };
}

/** 写真の行を、赤・緑・青・不透明度（写真のある所は 255、ない所は 0）で読むもの（RowWindow の source）。image：写真の本体か、その縮小版 */
export function photoRows(image, masks, bottomUp) {
  const width = image.getWidth(), height = image.getHeight(), mask = masks.find((each) => each.getWidth() === width && each.getHeight() === height), noData = image.getGDALNoData();
  const { PhotometricInterpretation: color, ExtraSamples: extra } = image.fileDirectory, hasAlpha = color === RGB && image.getSamplesPerPixel() === 4 && ALPHA.includes(extra?.[0]), bands = hasAlpha ? 4 : 3;
  return {
    w: width, h: height, bands: 4, block: bottomUp ? 1 : image.getTileHeight(),
    async read(top, bottom) {
      const window = windowOf({ grid: { width, height }, place: { bottomUp } }, top, bottom);
      const cells = hasAlpha ? await image.readRasters({ window, samples: [0, 1, 2, 3], interleave: true }) : await image.readRGB({ window, interleave: true });
      const [shown] = mask ? await mask.readRasters({ window, samples: [0] }) : [null], out = new Uint8Array(width * (bottom - top) * 4);
      for (let k = 0, at = 0, to = 0; to < out.length; k++, at += bands, to += 4) {
        const r = cells[at], g = cells[at + 1], b = cells[at + 2];
        if (shown ? !shown[k] : hasAlpha ? cells[at + 3] < 128 : noData !== null && r === noData && g === noData && b === noData) continue;
        out[to] = r;
        out[to + 1] = g;
        out[to + 2] = b;
        out[to + 3] = 255;
      }
      return upright(out, width * 4, bottomUp);
    },
  };
}
