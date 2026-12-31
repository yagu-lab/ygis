/**
 * ラスタを GeoTIFF（.tif）にする：Deflate 圧縮。QGIS などでそのまま開ける。
 *  上の行から順に、少しずつ受け取って圧縮するので、広いラスタでも、全体をメモリに載せずに書き出せる（画面のない Web Worker の中でも使える）。
 */
import { isGeographic } from '../core/crs.js';
import { Problem } from '../core/problem.js';

const STRIP_ROWS = 64;                 // この行数ごとに区切って圧縮する
const AT_ONCE = 4;                     // 同時に圧縮する区切りの数
const LARGEST = 2 ** 32 - 1;           // ファイルの大きさの上限（TIFF の決まり。4 GB）
const SIZES = { 2: 1, 3: 2, 4: 4, 12: 8 };          // 型の番号（文字・16ビット整数・32ビット整数・64ビット小数）→ バイト数

/** 値の型。table：値の並びの種類、bits：1つの値のビット数、format：TIFF の番号（1 整数、3 小数）、difference：左隣との差にしてから圧縮するか（整数の画像が、小さくなる） */
export const TYPES = {
  Float32: { table: Float32Array, bits: 32, format: 3 },
  Byte: { table: Uint8Array, bits: 8, format: 1, difference: true },
};

/** 座標系の見出し（GeoKey）：セルの面で表すことと、EPSG の番号。緯度・経度なら、単位が度であることも書く */
const geoKeys = (epsg) => (isGeographic(epsg) ? [1, 1, 0, 4, 1024, 0, 1, 2, 1025, 0, 1, 1, 2048, 0, 1, epsg, 2054, 0, 1, 9102] : [1, 1, 0, 3, 1024, 0, 1, 1, 1025, 0, 1, 1, 3072, 0, 1, epsg]);

const deflate = async (bytes) => new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(new CompressionStream('deflate'))).arrayBuffer());

/** 1行 width 個の値の並びを、左隣の画素との差にする（bands：1画素の値の数） */
function differences(rows, width, bands) {
  const out = rows.slice();
  for (let line = 0; line < rows.length; line += width) for (let k = line + bands; k < line + width; k++) out[k] = rows[k] - rows[k - bands];
  return out;
}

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

/** 書き出し中の GeoTIFF：new GeoTiffWriter(…) → add(行) を上から順に → finish() */
export class GeoTiffWriter {
  #parts = [];                         // 書き終えた区切り
  #offsets = [];
  #counts = [];
  #at = 8;                             // 次の区切りを置く位置（先頭の8バイトは、見出しの場所）
  #packing = [];                       // 圧縮しているところの区切り（順番どおり）
  #strip;                              // いま集めている区切り
  #filled = 0;                         // その中の、埋まった値の数

  /**
   * grid = { w, h, rx, ry（1セルの大きさ。m か、緯度・経度なら度）, x0, y0（左上の角の座標）, epsg, type（TYPES の名前。省くと Float32）, noData（値のないセルに入れてある数。null か、省くと書かない）, bands（1 か、赤・緑・青・不透明度の 4。省くと 1） }
   */
  constructor({ w, h, rx, ry, x0, y0, epsg, type = 'Float32', noData = null, bands = 1 }) {
    Object.assign(this, { w, h, rx, ry, x0, y0, epsg, type, noData, bands, width: w * bands });
    this.#strip = this.#newStrip(0);
  }

  #newStrip(row) { return new TYPES[this.type].table(Math.min(STRIP_ROWS, this.h - row) * this.width); }

  /** 次の行（何行でもよい）を加える。values：左から右へ並べた値 */
  async add(values) {
    for (let from = 0; from < values.length;) {
      const part = values.subarray(from, from + this.#strip.length - this.#filled);
      this.#strip.set(part, this.#filled);
      this.#filled += part.length;
      from += part.length;
      if (this.#filled < this.#strip.length) return;
      const strip = this.#strip, done = this.#offsets.length + this.#packing.length + 1;
      this.#packing.push(deflate(TYPES[this.type].difference ? differences(strip, this.width, this.bands) : strip));
      this.#filled = 0;
      this.#strip = this.#newStrip(Math.min(this.h, done * STRIP_ROWS));
      if (this.#packing.length >= AT_ONCE) await this.#settle();
    }
  }

  /** 一番前の区切りの圧縮を待って、ファイルに加える */
  async #settle() {
    const strip = await this.#packing.shift(), padded = strip.length & 1;
    this.#parts.push(new Blob([strip, new Uint8Array(padded)]));       // Blob にすると、大きなものは、ブラウザがメモリの外に置ける
    this.#offsets.push(this.#at);
    this.#counts.push(strip.length);
    this.#at += strip.length + padded;
    if (this.#at > LARGEST) throw new Problem('ファイルが 4 GB を超えるため、書き出せません。範囲を小さくするか、セルを大きくしてください。');
  }

  /** → Blob */
  async finish() {
    while (this.#packing.length) await this.#settle();
    const { w, h, rx, ry, x0, y0, epsg, noData, bands } = this, { bits, format, difference } = TYPES[this.type], each = (value) => Array(bands).fill(value);
    const ifd = directory([
      [256, 4, [w]], [257, 4, [h]], [258, 3, each(bits)], [259, 3, [8]], [262, 3, [bands > 1 ? 2 : 1]], [273, 4, this.#offsets], [277, 3, [bands]], [278, 4, [STRIP_ROWS]], [279, 4, this.#counts], [284, 3, [1]],
      ...(difference ? [[317, 3, [2]]] : []), ...(bands > 3 ? [[338, 3, [2]]] : []), [339, 3, each(format)],
      [33550, 12, [rx, ry, 0]], [33922, 12, [0, 0, 0, x0, y0, 0]],
      [34735, 3, geoKeys(epsg)],
      ...(noData === null ? [] : [[42113, 2, [...new TextEncoder().encode(String(noData)), 0]]]),
    ], this.#at);
    const header = new DataView(new ArrayBuffer(8));
    header.setUint16(0, 0x4949, true);
    header.setUint16(2, 42, true);
    header.setUint32(4, this.#at, true);
    return new Blob([header, ...this.#parts, ifd], { type: 'image/tiff' });
  }
}

/** 全体がメモリにある表 grid = { data（左上から右へ並べた値）, ほかは GeoTiffWriter と同じ } → Blob。onProgress(文字, 0〜1)・signal：進み具合と中止 */
export async function writeGeoTiff({ data, ...grid }, { onProgress, signal }) {
  const writer = new GeoTiffWriter(grid), { width, h } = writer;
  for (let row = 0; row < h; row += STRIP_ROWS) {
    signal.throwIfAborted();
    onProgress('ファイルを書き込んでいます', row / h);
    await writer.add(data.subarray(row * width, Math.min(h, row + STRIP_ROWS) * width));
  }
  return writer.finish();
}
