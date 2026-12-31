/**
 * 写真・図面の画像（TIFF）を読む（raster-worker.js の中で使う）。
 *  広い写真は、中に入っている縮小版を使うか、step×step 画素の平均にまとめて、MAX_PIXELS に収める。
 *  グラフィック機能に渡しやすいよう、CHUNK 画素四方の画像に切り分けて返す。写真のない所（透明・NoData）は、透けるようにする。
 */
import { BAND_CELLS, photoRows, relativesOf } from './raster-source.js';

const MAX_PIXELS = 48e6;               // 保持する画素数の上限
const CHUNK = 2048;

const pixels = (image) => image.getWidth() * image.getHeight();

/** raster：openRaster の結果 → { w, h（画素の数）, step（まとめた画素数）, width, height（読んだ画像の画素数）, chunks: [{ x, y, w, h, bitmap }] }。progress(0〜1) */
export async function readPhoto({ tiff, image: main, place: { bottomUp } }, progress) {
  const { reduced, masks } = await relativesOf(tiff, main), fitting = reduced.filter((image) => pixels(image) <= MAX_PIXELS && pixels(image) >= MAX_PIXELS / 5);
  // 上限より大きい写真は、ちょうどよい縮小版があればそれを、なければ、上限より大きいもののうち一番小さいものを平均する
  const image = pixels(main) <= MAX_PIXELS ? main : fitting.sort((a, b) => pixels(b) - pixels(a))[0] ?? [main, ...reduced].filter((each) => pixels(each) > MAX_PIXELS).sort((a, b) => pixels(a) - pixels(b))[0];
  const { w: width, h: height, block, read } = photoRows(image, masks, bottomUp), step = Math.ceil(Math.sqrt(width * height / MAX_PIXELS));
  const w = Math.ceil(width / step), h = Math.ceil(height / step), rowsAtOnce = Math.max(1, Math.round(BAND_CELLS / width / block)) * block;
  const chunks = [], sum = new Float64Array(w * 4);
  let row = [];                                                 // いま塗っている、横1列分の画像

  /** 横1列分の画像の並びを用意する */
  const open = (y) => Array.from({ length: Math.ceil(w / CHUNK) }, (_, k) => { const x = k * CHUNK, cw = Math.min(CHUNK, w - x), ch = Math.min(CHUNK, h - y); return { x, y, w: cw, h: ch, data: new Uint8ClampedArray(cw * ch * 4) }; });
  const put = (j) => {
    for (const { x, y, w: cw, data } of row) {
      for (let i = x, to = (j - y) * cw * 4; i < x + cw; i++, to += 4) {
        const n = sum[i * 4 + 3];
        if (!n) continue;
        data[to] = sum[i * 4] / n;
        data[to + 1] = sum[i * 4 + 1] / n;
        data[to + 2] = sum[i * 4 + 2] / n;
        data[to + 3] = 255;
      }
    }
  };
  /** 塗り終えた列を、画像にする */
  const close = async () => {
    for (const { x, y, w: cw, h: ch, data } of row) chunks.push({ x, y, w: cw, h: ch, bitmap: await createImageBitmap(new ImageData(data, cw, ch), { premultiplyAlpha: 'none' }) });
  };

  for (let top = 0; top < height; top += rowsAtOnce) {
    progress(top / height);
    const bottom = Math.min(height, top + rowsAtOnce), cells = await read(top, bottom);
    for (let line = top, from = 0; line < bottom; line++) {
      for (let col = 0; col < width; col++, from += 4) {
        if (!cells[from + 3]) continue;
        const k = ((col / step) | 0) * 4;
        sum[k] += cells[from];
        sum[k + 1] += cells[from + 1];
        sum[k + 2] += cells[from + 2];
        sum[k + 3]++;
      }
      if ((line + 1) % step && line + 1 < height) continue;
      const j = (line / step) | 0;
      if (!(j % CHUNK)) row = open(j);
      put(j);
      sum.fill(0);
      if ((j + 1) % CHUNK === 0 || j + 1 === h) await close();
    }
  }
  return { w, h, step, width, height, chunks };
}
