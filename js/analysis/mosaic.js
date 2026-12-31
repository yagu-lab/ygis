/** となり合うラスタ（DEM・DSM）を、1枚の升目につなげる（水流・集水域解析で使う。範囲と升目の枠を決める所は、地形フォロー用 DSM 変換でも使う） */
import { NODATA, NODATA_LIMIT } from '../io/dem-format.js';

const NEXT_TO = 3;                               // つなげた範囲の広さが、それぞれの広さの合計のこの倍以内なら、となり合うラスタとみなす
const SNUG = 1e-3;                        // 升目のずれがこれより小さければ、ちょうど同じ升目とみなす（セルの大きさに対する割合）

/** いちばん細かいラスタ */
export const finestOf = (rasters) => rasters.reduce((best, raster) => (raster.rx < best.rx ? raster : best));
const unionOf = (rasters) => rasters.map(({ extent }) => extent).reduce((a, b) => [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[2], b[2]), Math.max(a[3], b[3])]);
export const areaOf = ([west, south, east, north]) => (east - west) * (north - south);
/** となり合っていて、つなげて使えるか */
export const areNeighbors = (rasters) => rasters.length > 1 && areaOf(unionOf(rasters)) <= NEXT_TO * rasters.reduce((sum, { extent }) => sum + areaOf(extent), 0);

/** rasters のある範囲 [西, 南, 東, 北]。box があれば、その中だけ（重ならなければ、広さは 0） */
export function frameOf(rasters, box) {
  const [west, south, east, north] = unionOf(rasters);
  if (!box) return [west, south, east, north];
  const left = Math.max(west, box[0]), bottom = Math.max(south, box[1]);
  return [left, bottom, Math.max(left, Math.min(east, box[2])), Math.max(bottom, Math.min(north, box[3]))];
}

/** 範囲 [西, 南, 東, 北] を囲む、raster の升目（1セルの大きさは、その scale 倍）の枠 { left, top（raster の左上から、何セル目か）, x0, y0, rx, ry, w, h } */
export function gridAround(raster, [west, south, east, north], scale = 1) {
  const rx = raster.rx * scale, ry = raster.ry * scale, left = Math.floor((west - raster.x0) / rx + SNUG), top = Math.floor((raster.y0 - north) / ry + SNUG), x0 = raster.x0 + left * rx, y0 = raster.y0 - top * ry;
  return { left, top, x0, y0, rx, ry, w: Math.ceil((east - x0) / rx - SNUG), h: Math.ceil((y0 - south) / ry - SNUG) };
}

/** 表 { data, w, h } の、升目の上の位置 (u, v) の標高を読む関数。まわり4セルから補間する（ちょうどセルの真ん中なら、そのままの値）。標高のないセルの上では NODATA */
function reader({ data, w, h }) {
  const at = (i, j) => (i < 0 || j < 0 || i >= w || j >= h || data[j * w + i] < NODATA_LIMIT ? null : data[j * w + i]);
  return (u, v) => {
    const own = at(Math.round(u), Math.round(v));
    if (own === null || (Math.abs(u - Math.round(u)) < SNUG && Math.abs(v - Math.round(v)) < SNUG)) return own ?? NODATA;
    const i = Math.floor(u), j = Math.floor(v), fu = u - i, fv = v - j;
    let sum = 0, weights = 0;
    for (const [z, weight] of [[at(i, j), (1 - fu) * (1 - fv)], [at(i + 1, j), fu * (1 - fv)], [at(i, j + 1), (1 - fu) * fv], [at(i + 1, j + 1), fu * fv]]) if (z !== null) { sum += z * weight; weights += weight; }
    return sum / weights;
  };
}

/**
 * rasters（前のものほど優先）の標高を、枠 { x0, y0, rx, ry, w, h } の升目に合わせて、表 z（NODATA で埋めておく）に書き込む。
 * start・stride：z の中の、左上のセルの番号と、1行の長さ。rest(0〜1)：1行ごとに呼ぶ、一息つく関数（core/turns.js の breather）
 */
export async function lay(rasters, { x0, y0, rx, ry, w, h }, z, { start, stride }, rest) {
  for (const [n, raster] of rasters.toReversed().entries()) {                     // 下のものから書き、重なる所は、上のもので書きかえる
    const table = raster.tables.findLast(({ scale: own }) => raster.rx * own <= rx * (1 + SNUG)) ?? raster.tables[0], wide = raster.rx * table.scale, tall = raster.ry * table.scale, read = reader(table), readFinest = reader(raster.tables[0]);
    const { extent } = raster, columns = [Math.max(0, Math.floor((extent[0] - x0) / rx)), Math.min(w, Math.ceil((extent[2] - x0) / rx))], rows = [Math.max(0, Math.floor((y0 - extent[3]) / ry)), Math.min(h, Math.ceil((y0 - extent[1]) / ry))];
    for (let j = rows[0]; j < rows[1]; j++) {
      const down = raster.y0 - (y0 - (j + 0.5) * ry), line = start + j * stride;
      for (let i = columns[0]; i < columns[1]; i++) {
        const across = x0 + (i + 0.5) * rx - raster.x0;
        let height = read(across / wide - 0.5, down / tall - 0.5);
        if (height < NODATA_LIMIT && table.scale > 1) height = readFinest(across / raster.rx - 0.5, down / raster.ry - 0.5);          // 縮めた表は、セルの数が割り切れないと、右と下の端が欠ける。つなぎ目に、すき間を作らないように
        if (height >= NODATA_LIMIT) z[line + i] = height;
      }
      await rest((n + (j - rows[0]) / (rows[1] - rows[0])) / rasters.length);
    }
  }
}
