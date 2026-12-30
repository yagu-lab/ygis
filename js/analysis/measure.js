/**
 * 地形計測：線の斜距離・勾配、面の斜面積・傾斜を、地面（DEM）から計算する。
 *  surface は地面（core/surface.js）：heightAt（補間した標高）・slopeAt（傾斜）・rasterAt を使う。座標はすべて平面直角座標（m）。
 *
 *  水平距離・水平面積・水平周囲長：平面直角座標の上の平面の幾何（QGIS の length($geometry)・area($geometry)・perimeter($geometry) と同じ。楕円体の計算はしない）
 *  斜距離　：線を DEM の1セルの長さ以下に区切り、区切りごとの √(水平² + 高低²) を足す
 *  斜面積　：DEM のセルの中心を結ぶ升目ごとに傾きを求め、面の中での「斜面積÷水平面積」の平均を、正確な水平面積に掛ける
 *  　　　　　DEM の端と「値なし」の隣の、幅が半セルの帯は、標高はあっても傾きが決まらないので、すぐ内側の傾きを使う
 *  平均傾斜：セルの中心が面に入るセルの傾斜（QGIS の「傾斜」＋「ゾーン統計」の平均と同じ）
 *  DEM のない所は水平のまま数え、その割合を missing（0〜1）で返す。まったく DEM がないときは、地形の値を null にする
 */
import { crossings, signedArea } from '../core/geometry.js';

const DEFAULT_CELL = 0.5;
const FULL_EFFORT = 4e7;          // 1つの面で調べる升目の数の上限。超えるときは、行を等間隔に飛ばして調べる
export const QUICK_EFFORT = 1e5;  // 描いている途中の、速さを優先した概算のとき
const DEG = 180 / Math.PI;

/** 勾配（高さ÷水平距離）を、度と％にする */
export const gradient = (ratio) => ({ degree: Math.atan(ratio) * DEG, percent: ratio * 100 });

/** 線を cell 以下に区切ってたどる → { horizontal, slope, missing（標高のない長さ m）, distance: [始点からの水平距離], height: [標高（なければ NaN）] } */
export function traceLine(line, surface, cell = cellOf(surface, line[0])) {
  const distance = [0], height = [surface.heightAt(...line[0]) ?? NaN];
  let horizontal = 0, slope = 0, missing = 0;
  for (let i = 1; i < line.length; i++) {
    const [x0, y0] = line[i - 1], dx = line[i][0] - x0, dy = line[i][1] - y0, length = Math.hypot(dx, dy);
    if (!length) continue;
    const count = Math.ceil(length / cell - 1e-9), step = length / count;
    for (let k = 1; k <= count; k++) {
      const z = surface.heightAt(x0 + dx * k / count, y0 + dy * k / count) ?? NaN, rise = z - height.at(-1);
      if (rise === rise) slope += Math.hypot(step, rise);
      else { slope += step; missing += step; }
      distance.push(horizontal + step * k);
      height.push(z);
    }
    horizontal += length;
  }
  return { horizontal, slope, missing, distance, height };
}

/**
 * 水平距離 span の区間を線に沿ってずらしながら見た、一番急な勾配（高さ÷水平距離）。線が span より短いときは全体で見る。
 *  標高は標高点の間で直線とみなすので、一番急になるのは、区間の始まりか終わりが標高点に重なるとき。終わりの方は、線を逆向きにして調べる。
 */
function steepest({ distance, height, horizontal }, span) {
  return Math.max(steepestFromPoints(distance, height, horizontal, span),
    steepestFromPoints(distance.toReversed().map((d) => horizontal - d), height.toReversed(), horizontal, span));
}

/** 標高点から始まる区間だけを調べる（標高のある区間がなければ -1） */
function steepestFromPoints(distance, height, horizontal, span) {
  const width = Math.min(span, horizontal);
  let best = -1;
  for (let i = 0, j = 0; i < distance.length; i++) {
    const end = distance[i] + width;
    if (end > horizontal + 1e-6) break;
    while (j < distance.length - 1 && distance[j] < end - 1e-9) j++;
    const from = Math.max(0, j - 1), gap = distance[j] - distance[from];
    const z = gap ? height[from] + (height[j] - height[from]) * Math.min(1, (end - distance[from]) / gap) : height[j];
    const ratio = Math.abs(z - height[i]) / width;
    if (ratio > best) best = ratio;          // 標高がない区間（NaN）は選ばれない
  }
  return best;
}

const cellOf = (surface, [x, y]) => {
  const dem = surface.rasterAt(x, y) ?? surface.rasters[0];
  return dem ? Math.min(dem.rx, dem.ry) : DEFAULT_CELL;
};

/** 線の計測。lines は1つの地物の線の一覧（ふつう1本）、span は最大勾配を見る区間の長さ m */
function measureLine(lines, surface, span) {
  const traces = lines.map((line) => traceLine(line, surface));
  const total = (key) => traces.reduce((sum, t) => sum + t[key], 0);
  const horizontal = total('horizontal'), missing = horizontal ? total('missing') / horizontal : 0, finite = (z) => (Number.isFinite(z) ? z : null);
  const start = finite(traces[0].height[0]), end = finite(traces.at(-1).height.at(-1));
  const single = traces.length === 1;                // 離れた線の集まりでは、始点から終点への勾配に意味がない
  const rise = start !== null && end !== null ? end - start : null;
  const steep = Math.max(...traces.map((t) => steepest(t, span)));
  return {
    kind: 'line', parts: lines.length, horizontal, slope: horizontal && missing < 1 - 1e-9 ? total('slope') : null, start, end, rise,
    average: single && rise !== null && horizontal ? gradient(rise / horizontal) : null,
    steepest: steep >= 0 ? gradient(steep) : null, missing,
  };
}

/** 1つの面（外側の輪と穴）の、斜面積÷水平面積 の平均と、傾斜の合計を調べる */
function scanPolygon(rings, surface, effort) {
  let west = Infinity, east = -Infinity, south = Infinity, north = -Infinity;
  for (const [x, y] of rings[0]) { west = Math.min(west, x); east = Math.max(east, x); south = Math.min(south, y); north = Math.max(north, y); }
  const dem = surface.rasterAt((west + east) / 2, (south + north) / 2) ?? surface.rasters[0];
  const tally = { inside: 0, covered: 0, stretched: 0, slopes: 0, cells: 0 };
  if (!dem) return tally;
  const { rx, ry } = dem;
  // 升目の角を DEM のセルの中心に合わせる（標高は元の値そのものになる）
  const i0 = Math.floor((west - dem.x0) / rx - 0.5), i1 = Math.ceil((east - dem.x0) / rx - 0.5);
  const j0 = Math.floor((dem.y0 - north) / ry - 0.5), j1 = Math.ceil((dem.y0 - south) / ry - 0.5);
  const xAt = (i) => dem.x0 + (i + 0.5) * rx, yAt = (j) => dem.y0 - (j + 0.5) * ry;
  const zAt = (i, j) => surface.heightAt(xAt(i), yAt(j)) ?? NaN;
  // 標高を調べるのは、地面のある列だけ（面が地面よりずっと広いときに、速くするため）
  const extents = surface.rasters.map((raster) => raster.extent), columnOf = (x) => Math.round((x - dem.x0) / rx);
  const left = Math.max(i0, columnOf(Math.min(...extents.map(([x]) => x))) - 1), right = Math.min(i1, columnOf(Math.max(...extents.map(([, , x]) => x))) + 1);
  const readRow = (j) => {
    const row = new Float64Array(i1 - i0 + 1).fill(NaN);
    for (let i = left; i <= right; i++) row[i - i0] = zAt(i, j);
    return row;
  };
  /** 角の標高が nw・ne・sw・se の升目の、斜面積÷水平面積（標高のない角があれば NaN） */
  const stretchOf = (nw, ne, sw, se) => {
    const gx = (ne + se - nw - sw) / (2 * rx), gy = (sw + se - nw - ne) / (2 * ry);
    return Math.sqrt(1 + gx * gx + gy * gy);
  };
  /** セル (i, j) を角に持つ4つの升目のうち、傾きの決まるものの stretchOf の平均（1つも決まらなければ NaN） */
  const stretchAround = (i, j) => {
    const known = [[i - 1, j - 1], [i, j - 1], [i - 1, j], [i, j]].map(([p, q]) => stretchOf(zAt(p, q), zAt(p + 1, q), zAt(p, q + 1), zAt(p + 1, q + 1))).filter((stretch) => stretch === stretch);
    return known.length ? known.reduce((sum, stretch) => sum + stretch) / known.length : NaN;
  };
  /** y を通る横線の、面の中にある所を、升目ごとに visit(升目の番号 k, 始まり, 終わり) に渡す（位置は、i0 からのセルの数） */
  const eachPart = (y, visit) => {
    const xs = crossings(rings, y);
    for (let c = 0; c + 1 < xs.length; c += 2) {
      const a = (xs[c] - dem.x0) / rx - 0.5 - i0, b = (xs[c + 1] - dem.x0) / rx - 0.5 - i0;
      for (let k = Math.floor(a); k < b; k++) visit(k, Math.max(a, k), Math.min(b, k + 1));
    }
  };
  const count = (share, stretch) => {
    tally.inside += share;
    if (stretch === stretch) { tally.covered += share; tally.stretched += share * stretch; }
  };
  const skip = Math.ceil((i1 - i0) * (j1 - j0) / effort);
  const lines = Math.min(16, Math.ceil(24 * ry / (north - south || ry)));    // 小さな面は、1セルの中も何本かに分けて調べる
  let upper = null, upperRow = NaN;
  for (let j = j0; j < j1; j += skip) {
    if (upperRow !== j) upper = readRow(j);
    const lower = readRow(j + 1), stretches = new Float64Array(i1 - i0), isKnown = (k) => stretches[k] >= 1;      // 傾きが決まれば、必ず 1 以上
    let isRough = false;                   // この行に、傾きの決まらない升目があるか
    for (let k = 0; k < stretches.length; k++) {
      stretches[k] = stretchOf(upper[k], upper[k + 1], lower[k], lower[k + 1]);
      isRough ||= !isKnown(k);
    }
    for (let s = 0; s < lines; s++) eachPart(yAt(j) - ry * (s + 0.5) / lines, (k, from, to) => { if (isKnown(k)) count(to - from, stretches[k]); });
    // 傾きの決まらない升目は、角のセルの受け持ちごとに、4つに分けて数える（線を倍にするのは、上下の境目に重ねないため）
    if (isRough) {
      for (const [row, heights, first] of [[j, upper, 0], [j + 1, lower, lines]]) {
        const around = new Map(), stretchAt = (k) => {
          if (Number.isNaN(heights[k])) return NaN;
          if (!around.has(k)) around.set(k, stretchAround(i0 + k, row));
          return around.get(k);
        };
        for (let s = first; s < first + lines; s++) {
          eachPart(yAt(j) - ry * (s + 0.5) / (lines * 2), (k, from, to) => {
            if (isKnown(k)) return;
            const middle = k + 0.5;
            if (from < middle) count((Math.min(to, middle) - from) / 2, stretchAt(k));
            if (to > middle) count((to - Math.max(from, middle)) / 2, stretchAt(k + 1));
          });
        }
      }
    }
    const xs = crossings(rings, yAt(j));
    for (let c = 0; c + 1 < xs.length; c += 2) {
      for (let i = Math.ceil((xs[c] - dem.x0) / rx - 0.5); xAt(i) < xs[c + 1]; i++) {
        const slope = surface.slopeAt(xAt(i), yAt(j));
        if (slope !== null) { tally.slopes += slope; tally.cells++; }
      }
    }
    upper = lower;
    upperRow = j + 1;
  }
  return tally;
}

/** 面の計測。polygons は1つの地物の面の一覧（ふつう1つ） */
function measurePolygon(polygons, surface, effort) {
  let horizontal = 0, slope = 0, covered = 0, slopes = 0, cells = 0;
  const edge = { horizontal: 0, slope: 0 };
  for (const rings of polygons) {
    const area = rings.reduce((sum, ring, i) => sum + Math.abs(signedArea(ring)) * (i ? -1 : 1), 0);
    const tally = scanPolygon(rings, surface, effort), share = tally.inside ? tally.covered / tally.inside : 0;
    horizontal += area;
    covered += area * share;
    slope += tally.covered ? area * (share * tally.stretched / tally.covered + 1 - share) : area;
    slopes += tally.slopes;
    cells += tally.cells;
    for (const ring of rings) {
      const trace = traceLine(ring, surface);
      edge.horizontal += trace.horizontal;
      edge.slope += trace.slope;
    }
  }
  const middle = polygons[0][0][0];
  return {
    kind: 'polygon', parts: polygons.length, horizontal, slope: covered ? slope : null, perimeter: { ...edge, slope: covered ? edge.slope : null },
    average: cells ? slopes / cells : covered ? surface.slopeAt(...middle) : null,
    missing: horizontal ? 1 - covered / horizontal : 0,
  };
}

/** 点の計測 */
function measurePoint(points, surface) {
  const [e, n] = points[0];
  return { kind: 'point', parts: points.length, elevation: surface.valueAt(e, n), slope: surface.slopeAt(e, n) };
}

/** 地物の種類に合わせて計測する。effort：面で調べる升目の数の上限 */
export function measureShape(geometry, shape, surface, span, effort = FULL_EFFORT) {
  if (geometry === 'line') return measureLine(shape, surface, span);
  return geometry === 'polygon' ? measurePolygon(shape, surface, effort) : measurePoint(shape, surface);
}

const hectares = (value) => (value === null ? null : value / 1e4);

/** 計測値を属性テーブルに書き込むときのフィールド（名前は .dbf の決まりで半角10文字まで）。[名前, 説明, 小数の桁, 値の取り出し方] */
export const TERRAIN_FIELDS = {
  line: [
    ['HLEN_M', '水平距離 m', 2, (m) => m.horizontal], ['SLEN_M', '斜距離 m', 2, (m) => m.slope],
    ['Z_START', '始点標高 m', 2, (m) => m.start], ['Z_END', '終点標高 m', 2, (m) => m.end], ['DZ_M', '高低差 m', 2, (m) => m.rise],
    ['GRAD_DEG', '平均勾配 度', 1, (m) => m.average?.degree], ['GRAD_PCT', '平均勾配 ％', 1, (m) => m.average?.percent],
    ['GMAX_DEG', '最大勾配 度', 1, (m) => m.steepest?.degree], ['GMAX_PCT', '最大勾配 ％', 1, (m) => m.steepest?.percent],
  ],
  polygon: [
    ['HAREA_M2', '水平面積 ㎡', 2, (m) => m.horizontal], ['SAREA_M2', '斜面積 ㎡', 2, (m) => m.slope],
    ['HAREA_HA', '水平面積 ha', 4, (m) => hectares(m.horizontal)], ['SAREA_HA', '斜面積 ha', 4, (m) => hectares(m.slope)],
    ['HPERI_M', '水平周囲長 m', 2, (m) => m.perimeter.horizontal], ['SPERI_M', '斜周囲長 m', 2, (m) => m.perimeter.slope],
    ['SLOPE_DEG', '平均傾斜 度', 1, (m) => m.average],
  ],
  point: [['Z_M', '標高 m', 2, (m) => m.elevation], ['SLOPE_DEG', '傾斜 度', 1, (m) => m.slope]],
};
