/** 平面図形の計算（座標は [x, y]） */

/** 輪の面積。反時計回りなら正、時計回りなら負 */
export function signedArea(ring) {
  const [x0, y0] = ring[0];          // 大きな座標のけた落ちを避けるため、最初の点を原点にして計算する
  let total = 0;
  for (let i = 1; i < ring.length - 1; i++) {
    total += (ring[i][0] - x0) * (ring[i + 1][1] - y0) - (ring[i + 1][0] - x0) * (ring[i][1] - y0);
  }
  return total / 2;
}

/** 点が輪の中にあるか */
export function insideRing([x, y], ring) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i], [xj, yj] = ring[j];
    if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

/** insideRing を、同じ輪で何度も使うときのもの → (点) → 輪の中にあるか。頂点の多い輪でも速いように、辺を、南北の帯に分けておく */
export function insideTester(ring) {
  const box = growBox(ring), [, south, , north] = box, count = Math.min(5000, Math.ceil(ring.length / 8)), bandOf = (y) => Math.min(count - 1, Math.floor((y - south) / (north - south || 1) * count)), bands = Array.from({ length: count }, () => []);
  ring.forEach((end, i) => {
    const start = ring.at(i - 1), rows = [bandOf(start[1]), bandOf(end[1])].sort((a, b) => a - b);
    for (let row = rows[0]; row <= rows[1]; row++) bands[row].push(start, end);
  });
  return (point) => {
    if (!inBox(point, box)) return false;
    const [x, y] = point, band = bands[bandOf(y)];
    let inside = false;
    for (let i = 0; i < band.length; i += 2) {
      const [xi, yi] = band[i + 1], [xj, yj] = band[i];
      if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
    }
    return inside;
  };
}

/** 点が面（外側の輪と穴）の中にあるか */
export const insidePolygon = (point, [outer, ...holes]) => insideRing(point, outer) && !holes.some((hole) => insideRing(point, hole));

/** 点から折れ線までの一番近い所 → { distance, index（何番目の辺か）, point（辺の上の点） } */
export function nearestOnLine([x, y], line) {
  let best = { distance: Infinity };
  for (let index = 0; index < line.length - 1; index++) {
    const [ax, ay] = line[index], dx = line[index + 1][0] - ax, dy = line[index + 1][1] - ay;
    const t = Math.min(1, Math.max(0, ((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy || 1)));
    const point = [ax + dx * t, ay + dy * t], distance = Math.hypot(x - point[0], y - point[1]);
    if (distance < best.distance) best = { distance, index, point };
  }
  return best;
}

/** 水平線 y と輪の交点の x（小さい順。2つずつの間が、面の中になる） */
export function crossings(rings, y) {
  const xs = [];
  for (const ring of rings) {
    for (let i = 0; i < ring.length - 1; i++) {
      const [ax, ay] = ring[i], [bx, by] = ring[i + 1];
      if ((ay > y) !== (by > y)) xs.push(ax + (y - ay) / (by - ay) * (bx - ax));
    }
  }
  return xs.sort((a, b) => a - b);
}

/** 線分 a-b から radius 以内の所を、水平線 y で切った幅 [左, 右]（届かなければ null）。端の丸みは円、横の縁は、線分を radius だけずらした線になる */
export function reachAcross([ax, ay], [bx, by], radius, y) {
  if (y < Math.min(ay, by) - radius || y > Math.max(ay, by) + radius) return null;
  const xs = [];
  for (const [x, own] of [[ax, ay], [bx, by]]) {
    const half = Math.sqrt(radius * radius - (y - own) ** 2);
    if (half >= 0) xs.push(x - half, x + half);
  }
  const length = Math.hypot(bx - ax, by - ay);
  if (by !== ay) {
    for (const side of [-radius / length, radius / length]) {
      const t = (y - (ay + (bx - ax) * side)) / (by - ay);
      if (t >= 0 && t <= 1) xs.push(ax - (by - ay) * side + t * (bx - ax));
    }
  }
  return [Math.min(...xs), Math.max(...xs)];
}

/**
 * 折れ線 line のうち、点から radius 以内の所を、長さ dash・隙間 gap の破線にする → 短い折れ線の一覧。
 * 破線の位置は、line の始まりからの長さで決まるので、点を動かしても、破線は動かない
 */
export function dashesNear([x, y], line, radius, dash, gap) {
  const dashes = [], period = dash + gap;
  let start = 0, last = null;                          // start：いまの辺の始まりまでの長さ、last：前の破線 { points, end（終わりまでの長さ） }
  for (let i = 1; i < line.length; i++) {
    const [ax, ay] = line[i - 1], [bx, by] = line[i], length = Math.hypot(bx - ax, by - ay), end = start + length;
    if (boxesMeet([Math.min(ax, bx), Math.min(ay, by), Math.max(ax, bx), Math.max(ay, by)], [x, y, x, y], radius)) {
      const at = (s) => [ax + (bx - ax) * (s - start) / length, ay + (by - ay) * (s - start) / length];
      for (let k = Math.floor(start / period); k * period < end; k++) {
        const from = Math.max(start, k * period), to = Math.min(end, k * period + dash);
        if (to <= from) continue;
        const [e, n] = at((from + to) / 2);
        if (Math.hypot(e - x, n - y) > radius) continue;
        if (last?.end === from) { last.points.push(at(to)); last.end = to; } else dashes.push(last = { points: [at(from), at(to)], end: to });
      }
    }
    start = end;
  }
  return dashes.map(({ points }) => points);
}

export const distanceToLine = (point, line) => nearestOnLine(point, line).distance;

/** 輪（始点と終点は同じ点）が、自分自身と交わっているか（8の字など） */
export function crossesItself(ring) {
  const side = ([ax, ay], [bx, by], [x, y]) => Math.sign((bx - ax) * (y - ay) - (by - ay) * (x - ax));
  const count = ring.length - 1;
  for (let i = 0; i < count; i++) {
    for (let j = i + 2; j < count; j++) {
      if (!i && j === count - 1) continue;            // 始点を共有する隣どうし
      const [a, b, c, d] = [ring[i], ring[i + 1], ring[j], ring[j + 1]];
      if (side(a, b, c) * side(a, b, d) < 0 && side(c, d, a) * side(c, d, b) < 0) return true;
    }
  }
  return false;
}

/** 同じ位置が続く点を除き、許容幅の中で点を減らす（ダグラス・ポイカー法） */
export function simplify(points, tolerance) {
  const line = points.filter(([x, y], i) => !i || x !== points[i - 1][0] || y !== points[i - 1][1]);
  if (!tolerance || line.length < 3) return line;
  const keep = new Uint8Array(line.length), closed = line[0][0] === line.at(-1)[0] && line[0][1] === line.at(-1)[1];
  keep[0] = keep[line.length - 1] = 1;
  const stack = [[0, line.length - 1]];
  if (closed) {                      // 輪は、始点から一番遠い点で2つに分けてから減らす
    let far = 0, best = -1;
    line.forEach(([x, y], i) => { const d = Math.hypot(x - line[0][0], y - line[0][1]); if (d > best) { best = d; far = i; } });
    keep[far] = 1;
    stack.splice(0, 1, [0, far], [far, line.length - 1]);
  }
  while (stack.length) {
    const [from, to] = stack.pop(), [ax, ay] = line[from], dx = line[to][0] - ax, dy = line[to][1] - ay, square = dx * dx + dy * dy || 1;
    let far = 0, best = tolerance;
    for (let i = from + 1; i < to; i++) {
      const px = line[i][0] - ax, py = line[i][1] - ay, t = Math.min(1, Math.max(0, (px * dx + py * dy) / square)), d = Math.hypot(px - t * dx, py - t * dy);
      if (d > best) { best = d; far = i; }
    }
    if (far) { keep[far] = 1; stack.push([from, far], [far, to]); }
  }
  const kept = line.filter((_, i) => keep[i]);
  return closed && kept.length < 4 ? line : kept;
}

/** 2つの範囲 [西, 南, 東, 北] が、重なるか、reach 以内にあるか */
export const boxesMeet = (a, b, reach = 0) => a[0] <= b[2] + reach && a[2] >= b[0] - reach && a[1] <= b[3] + reach && a[3] >= b[1] - reach;

export const inBox = ([x, y], [west, south, east, north], reach = 0) => x >= west - reach && x <= east + reach && y >= south - reach && y <= north + reach;

/** 線分 a-b が、範囲に掛かるか */
function crossesBox([ax, ay], [bx, by], [west, south, east, north]) {
  let from = 0, to = 1;
  for (const [start, move, low, high] of [[ax, bx - ax, west, east], [ay, by - ay, south, north]]) {
    if (!move) { if (start < low || start > high) return false; continue; }
    const a = (low - start) / move, b = (high - start) / move;
    from = Math.max(from, Math.min(a, b));
    to = Math.min(to, Math.max(a, b));
  }
  return from <= to;
}

/** 図形 shape（それを囲む範囲は own）が、範囲 box に少しでも掛かるか */
export function meetsBox(geometry, shape, own, box) {
  if (!boxesMeet(own, box)) return false;
  if (geometry === 'point') return shape.some((point) => inBox(point, box));
  if (linesOf(geometry, shape).some((line) => line.some((point, i) => i && crossesBox(line[i - 1], point, box)))) return true;
  return geometry === 'polygon' && shape.some((polygon) => insidePolygon([box[0], box[1]], polygon));       // 範囲が、面の中にすっぽり入っている
}

/** 点の並びを囲む範囲 [西, 南, 東, 北]。start の範囲を広げて返す */
export function growBox(points, start = [Infinity, Infinity, -Infinity, -Infinity]) {
  const box = [...start];
  for (const [x, y] of points) {
    if (x < box[0]) box[0] = x;
    if (y < box[1]) box[1] = y;
    if (x > box[2]) box[2] = x;
    if (y > box[3]) box[3] = y;
  }
  return box;
}

/** 図形（shapefile.js の持ち方）を、折れ線の一覧にする：線はそのまま、面はすべての輪、点は空 */
export const linesOf = (geometry, shape) => (geometry === 'line' ? shape : geometry === 'polygon' ? shape.flat() : []);

const LEAST_POINTS = { line: 2, polygon: 4 };
/** 図形から、点の足りない線と輪を除く（何も残らなければ null） */
export function soundShape(geometry, shape) {
  const hasEnough = (points) => points.length >= LEAST_POINTS[geometry];
  const sound = geometry === 'point' ? shape : geometry === 'line' ? shape.filter(hasEnough) : shape.filter(([outer]) => hasEnough(outer)).map((rings) => rings.filter(hasEnough));
  return sound.length ? sound : null;
}

/** 図形のすべての点を変換する */
export function mapPoints(geometry, shape, fn) {
  if (geometry === 'point') return shape.map(fn);
  if (geometry === 'line') return shape.map((line) => line.map(fn));
  return shape.map((polygon) => polygon.map((ring) => ring.map(fn)));
}
