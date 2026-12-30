/**
 * 写真・図面の画像（TIFF）を読む（raster-worker.js の中で使う）。
 *  広い写真は、中に入っている縮小版を使うか、step×step 画素の平均にまとめて、MAX_PIXELS に収める。
 *  グラフィック機能に渡しやすいよう、CHUNK 画素四方の画像に切り分けて返す。写真のない所（透明・NoData）は、透けるようにする。
 */
const MAX_PIXELS = 48e6;               // 保持する画素数の上限
const BAND_PIXELS = 4e6;               // 1回に読む量の目安
const CHUNK = 2048;
const RGB = 2, PALETTE = 3, ALPHA = [1, 2];       // TIFF の番号：赤・緑・青の画像、色の番号の画像、4つ目の値が透明度
const REDUCED = 1, MASK = 4;           // TIFF の番号：縮小版、写真のある所を示す表

/** 白黒の濃淡だけの画像か */
export const isGray = (image) => image.getSamplesPerPixel() === 1 && image.fileDirectory.PhotometricInterpretation !== PALETTE;

/** 色の画像か（値が高さではなく、色の番号や濃さか）。asHeight：名前から、高さのデータと分かっているか */
export function isPhoto(image, asHeight) {
  const bands = image.getSamplesPerPixel(), bits = image.getBitsPerSample(0), palette = image.fileDirectory.PhotometricInterpretation === PALETTE;
  return (bands >= 3 && bits <= 16 && image.getSampleFormat(0) === 1) || (!asHeight && image.getSampleFormat(0) === 1 && (palette || bits <= 8));
}

/** ファイルの中の、同じ写真の縮小版と、写真のある所を示す表 */
async function relatives(tiff, main) {
  const reduced = [], masks = [], count = await tiff.getImageCount();
  for (let i = 1; i < count; i++) {
    const image = await tiff.getImage(i), type = image.fileDirectory.NewSubfileType ?? 0;
    if (type & MASK) masks.push(image); else if (type & REDUCED && image.getSamplesPerPixel() === main.getSamplesPerPixel()) reduced.push(image);
  }
  return { reduced, masks };
}

const pixels = (image) => image.getWidth() * image.getHeight();

/** → { w, h（画素の数）, step（まとめた画素数）, width, height（読んだ画像の画素数）, chunks: [{ x, y, w, h, bitmap }] }。progress(0〜1) */
export async function readPhoto(tiff, main, bottomUp, progress) {
  const { reduced, masks } = await relatives(tiff, main), fitting = reduced.filter((image) => pixels(image) <= MAX_PIXELS && pixels(image) >= MAX_PIXELS / 5);
  // 上限より大きい写真は、ちょうどよい縮小版があればそれを、なければ、上限より大きいもののうち一番小さいものを平均する
  const image = pixels(main) <= MAX_PIXELS ? main : fitting.sort((a, b) => pixels(b) - pixels(a))[0] ?? [main, ...reduced].filter((each) => pixels(each) > MAX_PIXELS).sort((a, b) => pixels(a) - pixels(b))[0];
  const width = image.getWidth(), height = image.getHeight(), step = Math.ceil(Math.sqrt(width * height / MAX_PIXELS));
  const mask = masks.find((each) => each.getWidth() === width && each.getHeight() === height), noData = image.getGDALNoData();
  const { PhotometricInterpretation: color, ExtraSamples: extra } = image.fileDirectory, hasAlpha = color === RGB && image.getSamplesPerPixel() === 4 && ALPHA.includes(extra?.[0]);
  const w = Math.ceil(width / step), h = Math.ceil(height / step), rowsAtOnce = Math.max(1, Math.round(BAND_PIXELS / width / image.getTileHeight())) * image.getTileHeight();
  const out = [], chunks = [], sum = new Float64Array(w * 4), bands = hasAlpha ? 4 : 3;

  /** 横1列分の画像の並びを用意する */
  const openRow = (y) => { for (let x = 0; x < w; x += CHUNK) out.push({ x, y, w: Math.min(CHUNK, w - x), h: Math.min(CHUNK, h - y), data: null }); };
  for (let y = 0; y < h; y += CHUNK) openRow(y);
  const across = Math.ceil(w / CHUNK);
  const put = (j) => {
    const row = Math.floor(j / CHUNK) * across;
    for (let k = 0; k < across; k++) {
      const chunk = out[row + k];
      chunk.data ??= new Uint8ClampedArray(chunk.w * chunk.h * 4);
      let to = (j - chunk.y) * chunk.w * 4;
      for (let i = chunk.x; i < chunk.x + chunk.w; i++, to += 4) {
        const n = sum[i * 4 + 3];
        if (!n) continue;
        chunk.data[to] = sum[i * 4] / n;
        chunk.data[to + 1] = sum[i * 4 + 1] / n;
        chunk.data[to + 2] = sum[i * 4 + 2] / n;
        chunk.data[to + 3] = 255;
      }
    }
  };
  /** 塗り終えた列を、画像にする */
  const close = async (row) => {
    for (const chunk of out.slice(row * across, (row + 1) * across)) {
      const { x, y, w: cw, h: ch, data } = chunk;
      chunks.push({ x, y, w: cw, h: ch, bitmap: await createImageBitmap(new ImageData(data, cw, ch), { premultiplyAlpha: 'none' }) });
      chunk.data = null;
    }
  };

  let filled = 0;
  for (let top = 0; top < height; top += rowsAtOnce) {
    progress(top / height);
    const bottom = Math.min(height, top + rowsAtOnce), window = [0, top, width, bottom];
    const cells = hasAlpha ? await image.readRasters({ window, samples: [0, 1, 2, 3], interleave: true }) : await image.readRGB({ window, interleave: true });
    const [shown] = mask ? await mask.readRasters({ window, samples: [0] }) : [null];
    for (let row = top; row < bottom; row++) {
      for (let col = 0, from = (row - top) * width; col < width; col++, from++) {
        const at = from * bands, r = cells[at], g = cells[at + 1], b = cells[at + 2];
        if (shown ? !shown[from] : hasAlpha ? cells[at + 3] < 128 : noData !== null && r === noData && g === noData && b === noData) continue;
        const k = ((col / step) | 0) * 4;
        sum[k] += r;
        sum[k + 1] += g;
        sum[k + 2] += b;
        sum[k + 3]++;
      }
      if ((row + 1) % step && row + 1 < height) continue;
      const j = (row / step) | 0;
      put(bottomUp ? h - 1 - j : j);
      sum.fill(0);
      filled++;
      if (!bottomUp && (filled % CHUNK === 0 || filled === h)) await close(Math.floor(j / CHUNK));
    }
  }
  if (bottomUp) for (let row = 0; row * across < out.length; row++) await close(row);
  return { w, h, step, width, height, chunks };
}
