/**
 * GeoTIFF の数値を、ファイルの中の区切り（ブロック：何行かの帯か、タイル）ごとに読む（raster-source.js の中で使う）。
 *  ライブラリ（geotiff.js）の読み方は、どんな形式も読めるかわりに、範囲の全体を元の型（Float64 なら1セル8バイト）の表に、1セルずつ広げてから渡す。
 *  ここでは、ブロックを1つほどくたびに Float32 に直すので、速く、作業用のメモリも少ない。よくある形式だけに使う（canReadBlocks）。
 */
import '../../lib/geotiff.js';

const LZW = 5, DEFLATE = [8, 32946];                                   // TIFF の圧縮の番号
const CLEAR = 256, END = 257, MOST_CODES = 4096;                       // LZW の決まりの番号
const BY_DIFFERENCE = 2, BY_BYTES = 3;                                 // TIFF の「予測」の番号：左隣との差、小数の値をバイトごとに分けた差
const ARRAYS = { UInt8: Uint8Array, UInt16: Uint16Array, UInt32: Uint32Array, Int8: Int8Array, Int16: Int16Array, Int32: Int32Array, Float32: Float32Array, Float64: Float64Array };
const FAR = 1 << 20;                                                   // ブロックの間がこれより空いていたら、分けて取り寄せる（バイト）

/** LZW をほどくもの。新しい組（前の組＋次の1文字）は、ほどいた結果の中に、そのままの並びで現れるので、その場所と長さだけを覚えて、そこから写す */
class LzwDecoder extends self.GeoTIFF.BaseDecoder {
  constructor({ TileWidth, TileLength, ImageWidth, ImageLength, RowsPerStrip, BitsPerSample, PlanarConfiguration }) {
    super();
    const cells = TileWidth ? TileWidth * TileLength : ImageWidth * Math.min(ImageLength, RowsPerStrip || ImageLength), bits = PlanarConfiguration === 2 ? BitsPerSample[0] : BitsPerSample.reduce((sum, each) => sum + each, 0);
    this.size = Math.ceil(cells * bits / 8);                          // ほどいたあとの、大きさの上限
  }

  decodeBlock(buffer) {
    const from = new Uint8Array(buffer), out = new Uint8Array(this.size), starts = new Uint32Array(MOST_CODES), lengths = new Uint32Array(MOST_CODES);
    let at = 0, held = 0, count = 0, bits = 9, next = CLEAR, start = 0, length = 0, to = 0;          // held・count：読みかけのビット、start・length：1つ前の組、length が 0 なら、区切りの直後
    while (to < out.length) {
      while (count < bits) {
        if (at >= from.length) return out.buffer.slice(0, to);
        held = held << 8 | from[at++];
        count += 8;
      }
      count -= bits;
      const code = held >>> count;
      held &= (1 << count) - 1;
      if (code === END) break;
      if (code === CLEAR) {
        bits = 9;
        next = END + 1;
        length = 0;
        continue;
      }
      if (length && next < MOST_CODES) {
        starts[next] = start;
        lengths[next++] = length + 1;
        if (next === (1 << bits) - 1 && bits < 12) bits++;
      }
      start = to;
      if (code < CLEAR) {
        out[to++] = code;
        length = 1;
        continue;
      }
      if (code >= next) throw new Error('LZW');
      length = lengths[code];
      for (let k = starts[code], end = Math.min(out.length, to + length); to < end;) out[to++] = out[k++];
    }
    return to < out.length ? out.buffer.slice(0, to) : out.buffer;
  }
}

const library = self.GeoTIFF.getDecoder({ Compression: DEFLATE[0] });
/** Deflate をほどくもの。ブラウザに備わった部品は、ライブラリの3〜4倍速い。使えないか、うまくほどけないときは、ライブラリに任せる */
class DeflateDecoder extends self.GeoTIFF.BaseDecoder {
  async decodeBlock(buffer) {
    try {
      return await new Response(new Blob([buffer]).stream().pipeThrough(new DecompressionStream('deflate'))).arrayBuffer();
    } catch {
      return (await library).decodeBlock(buffer);
    }
  }
}
self.GeoTIFF.addDecoder(LZW, async () => LzwDecoder);
self.GeoTIFF.addDecoder(DEFLATE, async () => DeflateDecoder);

/** 左隣との差で書かれた値 cells を、元の値に戻す。length：1行の値の数、every：左隣までの間隔 */
function addUp(cells, length, every) {
  if (cells instanceof Float64Array) {                                 // 8バイトの値は、整数とみなして、4バイトずつ、桁上がりを足しながら戻す
    const parts = new Uint32Array(cells.buffer);
    for (let row = 0; row < parts.length; row += 2 * length) {
      for (let k = row + 2 * every, end = row + 2 * length; k < end; k += 2) {
        const low = parts[k] + parts[k - 2 * every];
        parts[k] = low;
        parts[k + 1] += parts[k + 1 - 2 * every] + (low > 0xffffffff ? 1 : 0);
      }
    }
    return;
  }
  const whole = cells instanceof Float32Array ? new Uint32Array(cells.buffer) : cells;
  for (let row = 0; row < whole.length; row += length) for (let k = row + every, end = row + length; k < end; k++) whole[k] += whole[k - every];
}

/** バイトごとに分けた差で書かれた小数の値 cells を、元の値に戻す。1行に、すべての値の一番上のバイト、2番目のバイト…の順に並んでいる */
function gather(cells, length, every) {
  const bytes = new Uint8Array(cells.buffer), size = cells.BYTES_PER_ELEMENT, wide = length * size, line = new Uint8Array(wide), parts = new Uint32Array(cells.buffer), words = size / 4;
  for (let row = 0, to = 0; row < bytes.length; row += wide) {
    for (let k = 0; k < wide; k++) line[k] = k < every ? bytes[row + k] : bytes[row + k] + line[k - every];
    for (let k = 0; k < length; k++, to += words) {
      for (let word = 0, at = k; word < words; word++, at += 4 * length) parts[to + words - 1 - word] = line[at] << 24 | line[at + length] << 16 | line[at + 2 * length] << 8 | line[at + 3 * length];
    }
  }
}

/** この画像の、1つ目の値を、ブロックごとに読めるか。type：値の型（openRaster の grid.type） */
export const canReadBlocks = (image, type) => type in ARRAYS && (image.littleEndian || type.endsWith('Int8')) && new Set(image.fileDirectory.BitsPerSample).size === 1
  && ((image.fileDirectory.Predictor ?? 1) <= BY_DIFFERENCE || (image.fileDirectory.Predictor === BY_BYTES && ['Float32', 'Float64'].includes(type)));

/**
 * from〜to の行の1つ目の値を読んで、put(ブロックの値の並び, その中の位置, 値の間隔, 続けて何セルか, 行, 列) に渡す。
 * 値のないブロック（中身を省いてあるもの）では、値の並びを null にする
 */
export async function eachBlock(image, type, from, to, put) {
  const { fileDirectory: tags, isTiled, planarConfiguration, source } = image, width = image.getWidth(), wide = image.getTileWidth(), tall = image.getTileHeight(), across = Math.ceil(width / wide), every = planarConfiguration === 2 ? 1 : image.getSamplesPerPixel();
  const [offsets, sizes] = isTiled ? [tags.TileOffsets, tags.TileByteCounts] : [tags.StripOffsets, tags.StripByteCounts], decoder = await self.GeoTIFF.getDecoder(tags);
  /** ブロックを、値の並びにする */
  const unpack = async (packed) => {
    const cells = new ARRAYS[type](await decoder.decodeBlock(packed));
    if (tags.Predictor === BY_DIFFERENCE) addUp(cells, wide * every, every); else if (tags.Predictor === BY_BYTES) gather(cells, wide * every, every);
    return cells;
  };
  const last = Math.ceil(to / tall) * across;
  for (let k = Math.floor(from / tall) * across; k < last;) {
    // 続いて並んでいるブロックは、まとめて取り寄せる
    let end = k + 1;
    const near = (n) => sizes[n] && offsets[n] >= offsets[n - 1] + sizes[n - 1] && offsets[n] - offsets[n - 1] - sizes[n - 1] < FAR;
    while (end < last && sizes[k] && near(end)) end++;
    const base = offsets[k], [bytes] = sizes[k] ? await source.fetch([{ offset: base, length: offsets[end - 1] + sizes[end - 1] - base }]) : [];
    for (; k < end; k++) {
      const y = Math.floor(k / across) * tall, x = k % across * wide, bottom = Math.min(to, y + tall), cells = bytes ? await unpack(bytes.slice(offsets[k] - base, offsets[k] - base + sizes[k])) : null;
      if (cells?.length < (bottom - y) * wide * every) throw new Error('ブロックが途中で切れています');
      for (let row = Math.max(from, y); row < bottom; row++) put(cells, (row - y) * wide * every, every, Math.min(wide, width - x), row, x);
    }
  }
}
