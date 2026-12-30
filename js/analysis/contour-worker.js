/**
 * DEM から等高線を作り、シェイプファイルの中身にする Web Worker。
 *  受け取る：{ data, w, h, x0, y0, rx, ry（標高の表と、左上の角・セルの大きさ）, interval, field, tolerance（点を減らすときの許容幅 m。0 なら減らさない）, epsg }
 *  返す　　：{ type: 'progress', ratio } → { type: 'done', files（shp・shx・dbf・prj・cpg のバイト列）, count（線の数）, points（点の数） } か { type: 'error', message }
 *
 *  セルの中心を結ぶ升目ごとに、辺の上で標高がちょうど等高線の値になる所を求め（直線で補間）、つないでいく（マーチングスクエア法。QGIS と同じ）。
 */
import { simplify } from '../core/geometry.js';
import { explain, isMemoryError, Problem } from '../core/problem.js';
import { shapefileSet } from '../io/export-layer.js';
import { NODATA_LIMIT } from '../io/dem-format.js';

self.onmessage = ({ data: job }) => {
  try {
    const { lines, levels, points } = trace(job);
    if (!lines.length) throw new Problem('この間隔では、等高線が1本もできませんでした。間隔を狭くしてください。');
    const decimals = Math.min(3, (String(job.interval).split('.')[1] ?? '').length);
    const { files } = shapefileSet({
      geometry: 'line', epsg: job.epsg, encoding: 'utf-8', fields: [{ name: job.field, type: 'N', length: 12, decimals }],
      shapes: lines.map((line) => [line]), rows: levels.map((level) => [level]),
    });
    self.postMessage({ type: 'done', files, count: lines.length, points }, Object.values(files).map((bytes) => bytes.buffer));
  } catch (error) {
    self.postMessage({ type: 'error', message: isMemoryError(error) ? 'メモリが足りません。間隔を広げるか、「なめらかさ」を粗くしてください。' : explain(error) });
  }
};

function trace(job) {
  const { data, w, h, interval } = job;
  // 1回目：等高線（番号 n＝標高 ÷ 間隔）ごとに、升目を横切る線分がいくつあるかを数える。値がちょうど等高線の上の角は、高い側に数える
  const counts = new Map();
  const eachCell = (visit) => {
    for (let j = 0; j < h - 1; j++) {
      for (let i = 0; i < w - 1; i++) {
        const k = j * w + i, a = data[k], b = data[k + 1], c = data[k + w + 1], d = data[k + w];
        const low = Math.min(a, b, c, d);
        if (low < NODATA_LIMIT) continue;
        const high = Math.max(a, b, c, d);
        for (let n = Math.floor(low / interval); n * interval <= high; n++) if (n * interval > low) visit(n, n * interval, k, a, b, c, d);
      }
    }
  };
  eachCell((n, z, k, a, b, c, d) => counts.set(n, (counts.get(n) ?? 0) + (isSaddle(z, a, b, c, d) ? 2 : 1)));

  // 2回目：線分の両端（どの辺の上か）を、等高線ごとに書き込む
  const segments = new Map([...counts].map(([n, count]) => [n, { ends: new Float64Array(count * 2), used: 0 }]));
  eachCell((n, z, k, a, b, c, d) => {
    const store = segments.get(n);
    const top = k * 2, left = k * 2 + 1, bottom = (k + w) * 2, right = (k + 1) * 2 + 1;       // 辺の番号：横の辺は 2k、縦の辺は 2k+1
    const put = (from, to) => { store.ends[store.used++] = from; store.ends[store.used++] = to; };
    const code = (a >= z ? 8 : 0) | (b >= z ? 4 : 0) | (c >= z ? 2 : 0) | (d >= z ? 1 : 0);
    if (code === 5 || code === 10) {        // 向かい合う角どうしが高い升目は、真ん中の高さで、つなぎ方を決める
      const joined = ((a + b + c + d) / 4 >= z) === (code === 5);
      if (joined) { put(left, top); put(bottom, right); } else { put(left, bottom); put(top, right); }
      return;
    }
    const cut = [];
    if ((a >= z) !== (b >= z)) cut.push(top);
    if ((b >= z) !== (c >= z)) cut.push(right);
    if ((d >= z) !== (c >= z)) cut.push(bottom);
    if ((a >= z) !== (d >= z)) cut.push(left);
    put(cut[0], cut[1]);
  });

  const lines = [], levels = [], numbers = [...segments.keys()].sort((p, q) => p - q);
  let points = 0;
  numbers.forEach((n, i) => {
    for (const edges of connect(segments.get(n).ends)) {
      const line = simplify(edges.map((edge) => pointOn(job, edge, n * interval)), job.tolerance);
      if (line.length < 2) continue;
      lines.push(line);
      levels.push(+(n * interval).toFixed(6));
      points += line.length;
    }
    segments.delete(n);
    self.postMessage({ type: 'progress', ratio: 0.2 + 0.6 * (i + 1) / numbers.length });
  });
  return { lines, levels, points };
}

const isSaddle = (z, a, b, c, d) => (a >= z) === (c >= z) && (b >= z) === (d >= z) && (a >= z) !== (b >= z);

/** 辺の上で、標高がちょうど z になる点の座標 */
function pointOn({ data, w, x0, y0, rx, ry }, edge, z) {
  const k = Math.floor(edge / 2), vertical = edge % 2, i = k % w, j = Math.floor(k / w);
  const from = data[k], to = data[vertical ? k + w : k + 1], t = (z - from) / (to - from);
  return [x0 + (i + 0.5 + (vertical ? 0 : t)) * rx, y0 - (j + 0.5 + (vertical ? t : 0)) * ry];
}

/** 線分の両端の並び [始, 終, 始, 終, …] を、つながるだけつないだ線の一覧にする。どの辺も、線分の端になるのは多くて2回 */
function connect(ends) {
  const count = ends.length;
  let size = 16;
  while (size < count * 2) size *= 2;
  const keys = new Float64Array(size).fill(-1), first = new Int32Array(size), second = new Int32Array(size).fill(-1);     // 辺の番号 → その辺に来る端（多くて2つ）
  const slotOf = (edge) => {
    let slot = (Math.imul(edge % 0x7fffffff, 0x9e3779b1) >>> 0) & (size - 1);
    while (keys[slot] !== edge && keys[slot] !== -1) slot = (slot + 1) & (size - 1);
    return slot;
  };
  for (let e = 0; e < count; e++) {
    const slot = slotOf(ends[e]);
    if (keys[slot] === -1) { keys[slot] = ends[e]; first[slot] = e; } else second[slot] = e;
  }
  const partner = (e) => { const slot = slotOf(ends[e]); return first[slot] === e ? second[slot] : first[slot]; };       // 同じ辺に来る、もう1つの端
  const used = new Uint8Array(count / 2), lines = [];
  const follow = (start) => {        // 端 start から、反対の端へたどり続ける
    const line = [ends[start]];
    for (let e = start; e >= 0 && !used[e >> 1]; e = partner(e ^ 1)) {
      used[e >> 1] = 1;
      line.push(ends[e ^ 1]);
    }
    return line;
  };
  for (let e = 0; e < count; e++) if (!used[e >> 1] && partner(e) < 0) lines.push(follow(e));       // DEM の縁で切れる線を先に
  for (let e = 0; e < count; e += 2) if (!used[e >> 1]) lines.push(follow(e));                      // 残りは輪
  return lines;
}
