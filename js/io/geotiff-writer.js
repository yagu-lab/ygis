/** 高さの表を GeoTIFF（.tif）にする：32ビット小数・Deflate 圧縮。QGIS などでそのまま開ける */
import { getCrs } from '../core/crs.js';
import { NODATA } from './dem-format.js';

const STRIP_ROWS = 64;                 // この行数ごとに区切って圧縮する
const SIZES = { 2: 1, 3: 2, 4: 4, 12: 8 };          // 型の番号（文字・16ビット整数・32ビット整数・64ビット小数）→ バイト数

/** 座標系の見出し（GeoKey）：セルの面で表すことと、EPSG の番号。緯度・経度なら、単位が度であることも書く */
const geoKeys = (epsg) => (getCrs(epsg).kind === 'geographic' ? [1, 1, 0, 4, 1024, 0, 1, 2, 1025, 0, 1, 1, 2048, 0, 1, epsg, 2054, 0, 1, 9102] : [1, 1, 0, 3, 1024, 0, 1, 1, 1025, 0, 1, 1, 3072, 0, 1, epsg]);

const deflate = async (bytes) => new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(new CompressionStream('deflate'))).arrayBuffer());

/** 見出し（IFD）を作る。entries = [[番号, 型, 値の一覧]]、at：ファイルの中での位置 */
function directory(entries, at) {
  const head = 2 + entries.length * 12 + 4, sizeOf = ([, type, values]) => SIZES[type] * values.length;
  const outside = entries.filter((entry) => sizeOf(entry) > 4), total = outside.reduce((sum, entry) => sum + sizeOf(entry) + (sizeOf(entry) & 1), head);
  const view = new DataView(new ArrayBuffer(total));
  const put = (offset, type, values) => values.forEach((value, i) => {
    const place = offset + i * SIZES[type];
    if (type === 2) view.setUint8(place, value); else if (type === 3) view.setUint16(place, value, true); else if (type === 4) view.setUint32(place, value, true); else view.setFloat64(place, value, true);
  });
  view.setUint16(0, entries.length, true);
  let free = head;
  entries.forEach((entry, i) => {
    const [tag, type, values] = entry, place = 2 + i * 12, size = sizeOf(entry);
    view.setUint16(place, tag, true);
    view.setUint16(place + 2, type, true);
    view.setUint32(place + 4, values.length, true);
    if (size <= 4) { put(place + 8, type, values); return; }
    view.setUint32(place + 8, at + free, true);
    put(free, type, values);
    free += size + (size & 1);
  });
  return new Uint8Array(view.buffer);
}

/**
 * grid = { data（左上から右へ並べた高さ）, w, h, rx, ry（1セルの大きさ。m か、緯度・経度なら度）, x0, y0（左上の角の座標）, epsg, noData（値のないセルに入れてある数。省くと NODATA） }
 * → Blob。onProgress(文字, 0〜1)・signal：進み具合と中止
 */
export async function writeGeoTiff({ data, w, h, rx, ry, x0, y0, epsg, noData = NODATA }, { onProgress, signal }) {
  const parts = [], offsets = [], counts = [];
  let at = 8;
  for (let row = 0; row < h; row += STRIP_ROWS) {
    signal.throwIfAborted();
    onProgress('ファイルを書き込んでいます', row / h);
    const strip = await deflate(data.slice(row * w, Math.min(h, row + STRIP_ROWS) * w)), padded = strip.length & 1;
    parts.push(strip, new Uint8Array(padded));
    offsets.push(at);
    counts.push(strip.length);
    at += strip.length + padded;
  }
  const text = (value) => [...new TextEncoder().encode(value), 0];
  const ifd = directory([
    [256, 4, [w]], [257, 4, [h]], [258, 3, [32]], [259, 3, [8]], [262, 3, [1]], [273, 4, offsets], [277, 3, [1]], [278, 4, [STRIP_ROWS]], [279, 4, counts], [284, 3, [1]], [339, 3, [3]],
    [33550, 12, [rx, ry, 0]], [33922, 12, [0, 0, 0, x0, y0, 0]],
    [34735, 3, geoKeys(epsg)],
    [42113, 2, text(String(noData))],
  ], at);
  const header = new DataView(new ArrayBuffer(8));
  header.setUint16(0, 0x4949, true);
  header.setUint16(2, 42, true);
  header.setUint32(4, at, true);
  return new Blob([header, ...parts, ifd], { type: 'image/tiff' });
}
