/**
 * 標高の表を切り抜き、ジオイド高を足して（楕円体高）、WGS84（緯度・経度）の升目に置き直す Web Worker。
 *  受け取る：{ grid：{ z（NODATA で「値なし」）, w, h, x0, y0, rx, ry }, epsg（平面直角座標系）, rings（切り抜く範囲の、外周の輪の一覧。null なら全体）, margin（外側へ広げる幅 m）, geoid（ジオイド高 m）, noData（出力の「値なし」） }
 *  返す　　：{ data, w, h, rx, ry, x0, y0（度）, low, high（楕円体高の範囲）, lacking（範囲のうち、標高のない割合） }
 */
import '../../lib/proj4.js';
import { serve } from '../core/background.js';
import { fromLonLat } from '../core/crs.js';
import { growBox } from '../core/geometry.js';
import { Problem } from '../core/problem.js';
import { NODATA_LIMIT } from '../io/dem-format.js';
import { cellsIn, withBoxes } from './cells-in.js';
import { convertBox, Placer, smooth } from './resample.js';

const PROBES = 400;                    // 標高のない割合を見積もるときに調べる、縦・横それぞれの場所の数
const REPORT_ROWS = 64;

serve((order, { report }) => {
  const value = convert(order, report);
  return { value, transfer: [value.data.buffer] };
});

/** 範囲のうち、標高のない（DSM の外か、値なし）割合 0〜1 */
function lackingIn(rings, areas, margin, { z, w, h, x0, y0, rx, ry }) {
  const [west, south, east, north] = growBox(rings.flat()), frame = { w: PROBES, h: PROBES, x0: west - margin, y0: north + margin, rx: (east - west + 2 * margin) / PROBES, ry: (north - south + 2 * margin) / PROBES };
  let all = 0, lacking = 0;
  cellsIn(areas, frame, { margin }).forEach((isIn, k) => {
    if (!isIn) return;
    const i = Math.floor((frame.x0 + (k % PROBES + 0.5) * frame.rx - x0) / rx), j = Math.floor((y0 - frame.y0 + (Math.floor(k / PROBES) + 0.5) * frame.ry) / ry);
    all++;
    if (i < 0 || j < 0 || i >= w || j >= h || z[j * w + i] < NODATA_LIMIT) lacking++;
  });
  return all ? lacking / all : 0;
}

function convert({ grid, epsg, rings, margin, geoid, noData }, report) {
  const { z, w, h, x0, y0, rx, ry } = grid, areas = rings && withBoxes(rings.map((ring) => [ring])), inside = rings && cellsIn(areas, grid, { margin, step: (ratio) => report('切り抜いています', ratio * 0.2) });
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
  const [west, south, east, north] = convertBox([x0 + left * rx, y0 - (bottom + 1) * ry, x0 + (right + 1) * rx, y0 - top * ry], epsg, 4326);
  const lon = (west + east) / 2, lat = (south + north) / 2, reach = 5e-4, lengthOf = (dx, dy) => { const a = fromLonLat(epsg, lon - dx, lat - dy), b = fromLonLat(epsg, lon + dx, lat + dy); return Math.hypot(b[0] - a[0], b[1] - a[1]) / (2 * reach); };
  const size = Math.sqrt(rx * ry / (lengthOf(reach, 0) * lengthOf(0, reach))), columns = Math.max(1, Math.ceil((east - west) / size)), rows = Math.max(1, Math.ceil((north - south) / size));

  const placer = new Placer(columns, (i, j) => { const [e, n] = fromLonLat(epsg, west + (i + 0.5) * size, north - (j + 0.5) * size); return [(e - x0) / rx - 0.5, (y0 - n) / ry - 0.5]; }), { us, vs } = placer;
  const data = new Float32Array(columns * rows).fill(noData);
  let low = Infinity, high = -Infinity;
  for (let j = 0; j < rows; j++) {
    placer.row(j);
    for (let i = 0, at = j * columns; i < columns; i++, at++) {
      const u = us[i], v = vs[i], ni = Math.round(u), nj = Math.round(v), k = nj * w + ni;
      if (ni < 0 || nj < 0 || ni >= w || nj >= h || !has(k)) continue;                      // 切り抜く範囲と「値なし」は、一番近いセルで決める
      const height = smooth(z, 0, w, h, u, v, z[k]);
      const raised = height + geoid;
      data[at] = raised;
      if (raised < low) low = raised;
      if (raised > high) high = raised;
    }
    if (!(j % REPORT_ROWS)) report('WGS84 に変換しています', 0.2 + 0.8 * j / rows);
  }
  return { data, w: columns, h: rows, rx: size, ry: size, x0: west, y0: north, low, high, lacking: rings ? lackingIn(rings, areas, margin, grid) : 0 };
}
