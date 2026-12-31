/** 面（ポリゴン）を、ラスタの升目に写す：真ん中が面の中に入るセルに、印を付ける（QGIS・GDAL の、マスクでの切り抜きと同じ決め方） */
import { clamp } from '../core/format.js';
import { crossings, growBox, reachAcross } from '../core/geometry.js';

const REPORT_ROWS = 64;

/** 面 areas（[[外周の輪, 穴の輪…]…]）に、囲む範囲を添える。同じ面を何度も写すときのため */
export const withBoxes = (areas) => areas.map((rings) => ({ rings, box: growBox(rings[0]) }));

/**
 * 升目 grid の top〜bottom の行のうち、面の中のセルに 1 を付けた表。areas：withBoxes の結果
 * margin：面から外側へ広げる幅（座標の単位。使うときは、穴のない面だけ）、step(0〜1)：進み具合を知らせる関数
 */
export function cellsIn(areas, { w, h, x0, y0, rx, ry }, { top = 0, bottom = h, margin = 0, step = () => {} } = {}) {
  const inside = new Uint8Array(w * (bottom - top)), steps = new Int32Array(w + 1), columnOf = (x) => clamp(Math.ceil((x - x0) / rx - 0.5), 0, w);
  const near = areas.filter(({ box }) => box[3] + margin >= y0 - bottom * ry && box[1] - margin <= y0 - top * ry);
  const edges = margin ? near.flatMap(({ rings }) => rings.flatMap((ring) => ring.slice(1).map((end, i) => [ring[i], end]))) : [];
  for (let j = top; j < bottom; j++) {
    const y = y0 - (j + 0.5) * ry;
    steps.fill(0);                                             // その列から右へ、面がいくつ重なり始め（＋）、終わるか（－）
    const mark = (from, to) => { steps[columnOf(from)]++; steps[columnOf(to)]--; };
    for (const { rings, box } of near) {
      if (y < box[1] || y > box[3]) continue;
      const xs = crossings(rings, y);
      for (let k = 1; k < xs.length; k += 2) mark(xs[k - 1], xs[k]);
    }
    for (const [a, b] of edges) { const span = reachAcross(a, b, margin, y); if (span) mark(...span); }
    for (let i = 0, depth = 0, k = (j - top) * w; i < w; i++, k++) { depth += steps[i]; if (depth > 0) inside[k] = 1; }
    if (!(j % REPORT_ROWS)) step((j - top) / (bottom - top));
  }
  return inside;
}
