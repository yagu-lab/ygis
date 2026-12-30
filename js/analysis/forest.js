/**
 * DCM（樹冠高）を、森として見せるための下ごしらえ：測量の抜けの穴を見つけ、天然林と人工林を見分ける。
 *  計算は forest-worker.js に、帯状に分けて頼む（画面を固めず、広いデータでもメモリを使いすぎないため）。
 */
const COARSEST = 1.2;             // これより粗いと、木1本ずつの形が分からない（1セルの長さ m）
const STRIP_CELLS = 2e6;          // 1回に渡すセルの数の目安

/**
 * 「天然林の範囲」のつまみの位置（0〜1）と、見分けの境目（species の data を 0〜1 にしたとき、これより小さい所を天然林とみなす値）の対応。
 *  左端では、ほぼすべてを人工林、右端では、ほぼすべてを天然林とみなす。
 *  真ん中の 0.2 は、兵庫県の実測データ（sample/sample_dcm.tif）で、林種区分図と一番よく合う（5m より高い木の所の、約94%が一致する）値。
 *  左半分と右半分の幅の比 RATIO で、右へ行くほど大きく動く曲線にして、1目盛りで変わる面積の偏りをおさえる。
 */
const LEFT = -0.05, MIDDLE = 0.2, RIGHT = 1.05, RATIO = (RIGHT - MIDDLE) / (MIDDLE - LEFT);
export const boundaryAt = (place) => LEFT + (MIDDLE - LEFT) * (RATIO ** (place * 2) - 1) / (RATIO - 1);
/** 境目 → つまみの位置（boundaryAt の逆） */
export const placeOfBoundary = (boundary) => Math.log((boundary - LEFT) * (RATIO - 1) / (MIDDLE - LEFT) + 1) / Math.log(RATIO) / 2;

const results = new WeakMap();    // 値の表 → 結果の約束（複製したレイヤどうしで使い回す）

/** 木1本ずつの形が分かる細かさのデータか */
export const showsTrees = ({ rx, ry }) => Math.max(rx, ry) <= COARSEST;

/**
 * → { species：見分けの結果 { data（0 天然林らしい 〜 255 人工林らしい）, w, h, width, height（表全体の長さ m） }, levels：穴を埋めた、画面に描くための表（元の表は変えない） }
 * セルが粗いときは null
 */
export function studyForest(raster) {
  if (!results.has(raster)) results.set(raster, showsTrees(raster) ? study(raster).catch((error) => { console.error(error); return null; }) : Promise.resolve(null));
  return results.get(raster);
}

async function study(raster) {
  const { data, w, h, rx, ry, drawn } = raster, worker = new Worker(new URL('./forest-worker.js', import.meta.url), { type: 'module' }), pits = [];
  const ask = (message, transfer = []) => new Promise((resolve, reject) => {
    worker.onmessage = (event) => resolve(event.data);
    worker.onerror = (event) => reject(new Error(event.message));
    worker.postMessage(message, transfer);
  });
  try {
    const { block, margin } = await ask({ w, h, rx, ry }), rows = Math.max(1, Math.round(STRIP_CELLS / w / block)) * block;
    for (let top = 0; top < h; top += rows) {
      const from = Math.max(0, top - margin), strip = data.slice(from * w, Math.min(h, top + rows + margin) * w);
      pits.push(await ask({ strip, from, top, bottom: Math.min(h, top + rows) }, [strip.buffer]));
    }
    return { species: await ask({}), levels: drawn.w === w ? patch(drawn.levels, pits) : drawn.levels };      // まとめて描く広いデータでは、穴は平均されて目立たない
  } finally {
    worker.terminate();
  }
}

/** 穴を埋めた表を作る。縮小した表には、埋めた分を、まとめたセルの数で割って加える */
function patch(levels, pits) {
  if (!pits.some(({ at }) => at.length)) return levels;
  const [{ w }] = levels, filled = levels.map((level) => ({ ...level, data: level.data.slice() }));
  for (const { at, rise } of pits) {
    at.forEach((cell, k) => {
      const i = cell % w, j = Math.floor(cell / w);
      filled.forEach((level, l) => { level.data[Math.min(level.h - 1, j >> l) * level.w + Math.min(level.w - 1, i >> l)] += rise[k] / 4 ** l; });
    });
  }
  return filled;
}
