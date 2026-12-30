/**
 * 標高の表を切り抜き、ジオイド高を足して（楕円体高）、WGS84（緯度・経度）の升目に置き直す Web Worker。
 *  受け取る：{ grid：{ z（NODATA で「値なし」）, w, h, x0, y0, rx, ry }, epsg（平面直角座標系）, rings（切り抜く範囲の、外周の輪の一覧。null なら全体）, margin（外側へ広げる幅 m）, geoid（ジオイド高 m）, noData（出力の「値なし」） }
 *  返す　　：{ type: 'progress', text, ratio } → { type: 'done', made：{ data, w, h, rx, ry, x0, y0（度）, low, high（楕円体高の範囲）, lacking（範囲のうち、標高のない割合） } } か { type: 'error', message }
 */
import '../../lib/proj4.js';
import { fromLonLat, toLonLat } from '../core/crs.js';
import { clamp } from '../core/format.js';
import { crossings, growBox, reachAcross } from '../core/geometry.js';
import { explain, Problem } from '../core/problem.js';
import { NODATA_LIMIT } from '../io/dem-format.js';

const KNOT = 16;                       // 座標の変換は、このセルの数おきに正確に行い、間は比例で求める（0.5 m メッシュなら 8 m おき。ずれは 0.01 mm 未満）
const SIDES = 32;                      // 範囲の4辺を、この数に分けて変換する（緯度・経度では、辺がわずかに曲がるため）
const PROBES = 400;                    // 標高のない割合を見積もるときに調べる、縦・横それぞれの場所の数
const REPORT_ROWS = 64;

const report = (text, ratio) => self.postMessage({ type: 'progress', text, ratio });

self.onmessage = ({ data }) => {
  try {
    const made = convert(data);
    self.postMessage({ type: 'done', made }, [made.data.buffer]);
  } catch (error) {
    self.postMessage({ type: 'error', message: explain(error) });
  }
};

/** 範囲（輪の中と、そこから margin 以内）を、枠の升目に写す：真ん中が範囲に入るセルに、1 を付ける */
function cellsIn(rings, margin, { w, h, x0, y0, rx, ry }, step = null) {
  const inside = new Uint8Array(w * h), steps = new Int32Array(w + 1), columnOf = (x) => clamp(Math.ceil((x - x0) / rx - 0.5), 0, w);
  const edges = margin ? rings.flatMap((ring) => ring.slice(1).map((end, i) => [ring[i], end])) : [];
  for (let j = 0; j < h; j++) {
    const y = y0 - (j + 0.5) * ry;
    steps.fill(0);                                             // その列から右へ、範囲がいくつ重なり始め（＋）、終わるか（－）
    const mark = (from, to) => { steps[columnOf(from)]++; steps[columnOf(to)]--; };
    for (const ring of rings) { const xs = crossings([ring], y); for (let k = 1; k < xs.length; k += 2) mark(xs[k - 1], xs[k]); }
    for (const [a, b] of edges) { const span = reachAcross(a, b, margin, y); if (span) mark(...span); }
    for (let i = 0, depth = 0, k = j * w; i < w; i++, k++) { depth += steps[i]; if (depth > 0) inside[k] = 1; }
    if (step && !(j % REPORT_ROWS)) step(j / h);
  }
  return inside;
}

/** 範囲のうち、標高のない（DSM の外か、値なし）割合 0〜1 */
function lackingIn(rings, margin, { z, w, h, x0, y0, rx, ry }) {
  const [west, south, east, north] = growBox(rings.flat()), frame = { w: PROBES, h: PROBES, x0: west - margin, y0: north + margin, rx: (east - west + 2 * margin) / PROBES, ry: (north - south + 2 * margin) / PROBES };
  let all = 0, lacking = 0;
  cellsIn(rings, margin, frame).forEach((isIn, k) => {
    if (!isIn) return;
    const i = Math.floor((frame.x0 + (k % PROBES + 0.5) * frame.rx - x0) / rx), j = Math.floor((y0 - frame.y0 + (Math.floor(k / PROBES) + 0.5) * frame.ry) / ry);
    all++;
    if (i < 0 || j < 0 || i >= w || j >= h || z[j * w + i] < NODATA_LIMIT) lacking++;
  });
  return all ? lacking / all : 0;
}

function convert({ grid, epsg, rings, margin, geoid, noData }) {
  const { z, w, h, x0, y0, rx, ry } = grid, inside = rings && cellsIn(rings, margin, grid, (ratio) => report('切り抜いています', ratio * 0.2));
  const has = (k) => z[k] >= NODATA_LIMIT && (!inside || inside[k] === 1);

  // 値のあるセルを囲む範囲
  let left = w, right = -1, top = h, bottom = -1;
  for (let j = 0, k = 0; j < h; j++) {
    for (let i = 0; i < w; i++, k++) {
      if (!has(k)) continue;
      if (i < left) left = i;
      if (i > right) right = i;
      if (j < top) top = j;
      bottom = j;
    }
  }
  if (right < 0) throw new Problem('切り抜く範囲に、標高の入ったセルがありません。');

  // 出力の升目：度で正方形のセル。1セルの広さは、もとのセルと同じにする（QGIS・GDAL の標準の変換と同じ考え方）
  const [e0, e1, n1, n0] = [x0 + left * rx, x0 + (right + 1) * rx, y0 - top * ry, y0 - (bottom + 1) * ry], along = Array.from({ length: SIDES + 1 }, (_, k) => k / SIDES);
  const [west, south, east, north] = growBox(along.flatMap((t) => [[e0 + (e1 - e0) * t, n0], [e0 + (e1 - e0) * t, n1], [e0, n0 + (n1 - n0) * t], [e1, n0 + (n1 - n0) * t]]).map(([e, n]) => toLonLat(epsg, e, n)));
  const lon = (west + east) / 2, lat = (south + north) / 2, reach = 5e-4, lengthOf = (dx, dy) => { const a = fromLonLat(epsg, lon - dx, lat - dy), b = fromLonLat(epsg, lon + dx, lat + dy); return Math.hypot(b[0] - a[0], b[1] - a[1]) / (2 * reach); };
  const size = Math.sqrt(rx * ry / (lengthOf(reach, 0) * lengthOf(0, reach))), columns = Math.max(1, Math.ceil((east - west) / size)), rows = Math.max(1, Math.ceil((north - south) / size));

  // 出力のセルの真ん中 → もとの升目の上の位置（セルの真ん中が整数）
  const place = (i, j) => { const [e, n] = fromLonLat(epsg, west + (i + 0.5) * size, north - (j + 0.5) * size); return [(e - x0) / rx - 0.5, (y0 - n) / ry - 0.5]; };
  const knots = Math.ceil(columns / KNOT) + 1, knotRow = (j) => Array.from({ length: knots }, (_, k) => place(k * KNOT, j));
  const data = new Float32Array(columns * rows).fill(noData);
  let low = Infinity, high = -Infinity, upper = null, lower = knotRow(0);
  for (let j = 0; j < rows; j++) {
    const down = j % KNOT / KNOT;
    if (!down) { upper = lower; lower = knotRow(j + KNOT); }
    for (let i = 0, at = j * columns; i < columns; i++, at++) {
      const k = Math.floor(i / KNOT), across = i % KNOT / KNOT, [a, b, c, d] = [upper[k], upper[k + 1], lower[k], lower[k + 1]];
      const u = (a[0] * (1 - across) + b[0] * across) * (1 - down) + (c[0] * (1 - across) + d[0] * across) * down, v = (a[1] * (1 - across) + b[1] * across) * (1 - down) + (c[1] * (1 - across) + d[1] * across) * down;
      const ni = Math.round(u), nj = Math.round(v);
      if (ni < 0 || nj < 0 || ni >= w || nj >= h || !has(nj * w + ni)) continue;                      // 切り抜く範囲と「値なし」は、一番近いセルで決める
      const i0 = clamp(Math.floor(u), 0, Math.max(0, w - 2)), j0 = clamp(Math.floor(v), 0, Math.max(0, h - 2)), corner = j0 * w + i0;
      const nw = z[corner], ne = z[corner + 1], sw = z[corner + w], se = z[corner + w + 1], fu = clamp(u - i0, 0, 1), fv = clamp(v - j0, 0, 1);
      const height = nw >= NODATA_LIMIT && ne >= NODATA_LIMIT && sw >= NODATA_LIMIT && se >= NODATA_LIMIT ? (nw * (1 - fu) + ne * fu) * (1 - fv) + (sw * (1 - fu) + se * fu) * fv : z[nj * w + ni];
      const raised = height + geoid;
      data[at] = raised;
      if (raised < low) low = raised;
      if (raised > high) high = raised;
    }
    if (!(j % REPORT_ROWS)) report('WGS84 に変換しています', 0.2 + 0.8 * j / rows);
  }
  return { data, w: columns, h: rows, rx: size, ry: size, x0: west, y0: north, low, high, lacking: rings ? lackingIn(rings, margin, grid) : 0 };
}
