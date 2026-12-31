/** 点・線・面の図形の一覧を、裏側（Web Worker）と速くやり取りできる、数字の並びにする。図形の持ち方は io/shapefile.js と同じ */
const DEPTHS = { point: 0, line: 1, polygon: 2 };         // 点の並びまで、何段の入れ子になっているか

/** 図形の一覧（図形のないものは null） → { geometry, counts（段ごとの個数を、順に並べたもの）, points（座標） } */
export function pack(geometry, shapes) {
  const counts = [], points = [];
  const put = (items, depth) => {
    counts.push(items.length);
    for (const item of items) if (depth) put(item, depth - 1); else points.push(item[0], item[1]);
  };
  for (const shape of shapes) put(shape ?? [], DEPTHS[geometry]);
  return { geometry, counts: Uint32Array.from(counts), points: Float64Array.from(points) };
}

/** pack の逆 → 図形の一覧 */
export function unpack({ geometry, counts, points }) {
  const shapes = [];
  let c = 0, p = 0;
  const take = (depth) => Array.from({ length: counts[c++] }, () => (depth ? take(depth - 1) : [points[p++], points[p++]]));
  while (c < counts.length) { const shape = take(DEPTHS[geometry]); shapes.push(shape.length ? shape : null); }
  return shapes;
}

/** 図形の頂点の数 */
export const pointCount = (geometry, shape) => { const count = (items, depth) => (depth ? items.reduce((sum, item) => sum + count(item, depth - 1), 0) : items.length); return shape ? count(shape, DEPTHS[geometry]) : 0; };

/** 写さずに渡せる部分 */
export const buffersOf = ({ counts, points }) => [counts.buffer, points.buffer];
