/**
 * 面と線を「切る・まとめる・くり抜く」計算（座標は平面直角座標 m。面と線の持ち方は io/shapefile.js と同じ）。
 *  面の輪と切る線を、交わる所・触れる所ですべて区切って網にし、網の目（囲まれた小さな面）を1つずつ拾い出してから、
 *   切る　　 … もとの面の中にある目を、1つずつ別の面にする
 *   まとめる … どれかの面の中にある目を集めて、目と目の境を消す
 *   くり抜く … もとの面の中の目から、輪の中の目を除いて集める
 *  くり抜いた穴をふさぐのは、穴の輪を取り除くだけ。
 *  もとの頂点は、同じ配列のまま使う（動いていない点を、元ファイルの座標のまま残すため。layers/feature-set.js）。
 */
import { boxesMeet, crossings, growBox, inBox, insidePolygon, insideRing, nearestOnLine, signedArea } from './geometry.js';

export const TOUCH = 1e-4;             // これより近い点は同じ点、これより線に近い点は線の上の点とみなす m（スナップの計算の端数で、細いすき間が残らないように）

/** 同じ場所の点を、1つの配列にそろえる入れ物（先に入れた点が、その場所の代表になる） */
class Nodes {
  #cells = new Map();

  at(point) {
    const i = Math.floor(point[0] / TOUCH), j = Math.floor(point[1] / TOUCH);
    for (let p = i - 1; p <= i + 1; p++) {
      for (let q = j - 1; q <= j + 1; q++) {
        const found = this.#cells.get(`${p}/${q}`)?.find((other) => Math.hypot(other[0] - point[0], other[1] - point[1]) <= TOUCH);
        if (found) return found;
      }
    }
    const key = `${i}/${j}`;
    if (this.#cells.has(key)) this.#cells.get(key).push(point); else this.#cells.set(key, [point]);
    return point;
  }
}

/** 折れ線 → 辺の一覧 [{ a, b（両端）, cuts（途中で区切る点）, box }] */
function segmentsOf(line, nodes) {
  const points = line.map((point) => nodes.at(point));
  return points.slice(1).flatMap((b, i) => (b === points[i] ? [] : [{ a: points[i], b, cuts: [], box: growBox([points[i], b]) }]));
}

/** 2つの辺が出会う点を、それぞれの区切りに加える → 出会う点 */
function meet(s, t, nodes) {
  if (!boxesMeet(s.box, t.box, TOUCH)) return [];
  const met = [t.a, t.b].filter((point) => point === s.a || point === s.b);
  for (const [own, other] of [[s, t], [t, s]]) {
    for (const point of [other.a, other.b]) {
      if (point === own.a || point === own.b || nearestOnLine(point, [own.a, own.b]).distance > TOUCH) continue;
      own.cuts.push(point);
      met.push(point);
    }
  }
  if (met.length) return met;
  const side = ([ax, ay], [bx, by], [x, y]) => (bx - ax) * (y - ay) - (by - ay) * (x - ax);
  const p = side(t.a, t.b, s.a), q = side(t.a, t.b, s.b);
  if (p * q >= 0 || side(s.a, s.b, t.a) * side(s.a, s.b, t.b) >= 0) return [];
  const ratio = p / (p - q), point = nodes.at([0, 1].map((k) => s.a[k] + (s.b[k] - s.a[k]) * ratio));
  for (const own of [s, t]) if (point !== own.a && point !== own.b) own.cuts.push(point);
  return [point];
}

/** 辺を、区切りの点を入れた点の並びにする（端から順に） */
const stopsOf = ({ a, b, cuts }) => [a, ...[...new Set(cuts)].sort((p, q) => Math.hypot(p[0] - a[0], p[1] - a[1]) - Math.hypot(q[0] - a[0], q[1] - a[1])), b];

// ---- 網の目 ----

const angle = (from, to) => Math.atan2(to[1] - from[1], to[0] - from[0]);

/** 線の集まりを網にする → 点ごとの、つながる相手 Map(点 → Set(点))。行き止まりの線は除く */
function netOf(lines) {
  const nodes = new Nodes(), segments = lines.flatMap((line) => segmentsOf(line, nodes)).sort((s, t) => s.box[0] - t.box[0]), net = new Map();
  segments.forEach((segment, i) => {
    for (let k = i + 1; k < segments.length && segments[k].box[0] <= segment.box[2] + TOUCH; k++) meet(segment, segments[k], nodes);
  });
  const link = (from, to) => { if (net.has(from)) net.get(from).add(to); else net.set(from, new Set([to])); };
  for (const segment of segments) {
    stopsOf(segment).forEach((point, i, stops) => { if (i && point !== stops[i - 1]) { link(point, stops[i - 1]); link(stops[i - 1], point); } });
  }
  trim(net);
  return net;
}

function trim(net) {
  const loose = [...net.keys()].filter((point) => net.get(point).size === 1);
  while (loose.length) {
    const point = loose.pop(), [other] = net.get(point) ?? [];
    if (!other) continue;
    net.delete(point);
    net.get(other).delete(point);
    if (net.get(other).size === 1) loose.push(other);
    else if (!net.get(other).size) net.delete(other);
  }
}

/** 向きのある辺をたどって、輪にする。outgoing：点 → 行き先の一覧、来た方から時計回りに見て最初の行き先へ進む（左側の面の縁をたどることになる） */
function trace(outgoing) {
  const sorted = new Map([...outgoing].map(([point, ends]) => [point, [...ends].map((end) => ({ end, turn: angle(point, end) })).sort((p, q) => p.turn - q.turn)]));
  const used = new Map([...outgoing.keys()].map((point) => [point, new Set()])), rings = [];
  const next = (from, at) => {
    const ends = sorted.get(at), back = angle(at, from);
    return (ends.findLast(({ turn }) => turn < back) ?? ends.at(-1)).end;
  };
  for (const [start, ends] of outgoing) {
    for (const first of ends) {
      if (used.get(start).has(first)) continue;
      const ring = [start];
      for (let from = start, to = first; !used.get(from).has(to); [from, to] = [to, next(from, to)]) {
        used.get(from).add(to);
        ring.push(to);
      }
      rings.push(ring);
    }
  }
  return rings;
}

/** 同じ点を2度通る輪を、その点で分けて、1度ずつしか通らない輪にする */
function untangle(ring) {
  const loops = [], path = [], place = new Map();
  for (const point of ring) {
    if (place.has(point)) {
      const loop = path.splice(place.get(point));
      loop.forEach((each) => place.delete(each));
      if (loop.length > 2) loops.push([...loop, point]);
    }
    place.set(point, path.length);
    path.push(point);
  }
  return loops;
}

/** 輪の集まり（外側は反時計回り、穴は時計回り）→ 面の一覧。穴は、それを囲む一番小さな外側の輪に入れる */
function assemble(rings) {
  const loops = rings.flatMap(untangle).map((ring) => ({ ring, area: signedArea(ring), box: growBox(ring) }));
  const outers = loops.filter(({ area }) => area > 0).sort((p, q) => p.area - q.area).map((loop) => ({ ...loop, polygon: [loop.ring] }));
  for (const { ring, area } of loops) {
    if (area >= 0) continue;
    const [a, b] = ring, probe = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];      // 頂点は、外側の輪に触れていることがあるので、辺の真ん中で調べる
    outers.find((outer) => inBox(probe, outer.box) && insideRing(probe, outer.ring) && !(outer.ring.includes(a) && outer.ring.includes(b)))?.polygon.push(ring);     // 同じ辺を持つ輪は、穴の中にある面
  }
  return outers.map(({ polygon }) => polygon);
}

/** 面の中の1点（縁から離れた所） */
function middleOf(polygon) {
  const heights = [...new Set(polygon[0].map(([, y]) => y))].sort((a, b) => a - b), gaps = heights.slice(1).map((y, i) => y - heights[i]), at = gaps.indexOf(gaps.reduce((a, b) => Math.max(a, b)));
  const y = (heights[at] + heights[at + 1]) / 2, xs = crossings(polygon, y);
  let best = [xs[0], xs[1]];
  for (let i = 2; i + 1 < xs.length; i += 2) if (xs[i + 1] - xs[i] > best[1] - best[0]) best = [xs[i], xs[i + 1]];
  return [(best[0] + best[1]) / 2, y];
}

/** 線の集まりが囲む、網の目の一覧 [{ polygon, middle（中の1点） }] */
function cellsOf(lines) {
  const net = netOf(lines);
  for (;;) {
    const rings = trace(net), owner = new Map([...net.keys()].map((point) => [point, new Map()]));
    rings.forEach((ring, k) => ring.forEach((point, i) => { if (i) owner.get(ring[i - 1]).set(point, k); }));
    // 両側が同じ目になる線（面と面、面と穴をつなぐだけの線）は、何も区切っていないので除く
    const bridges = [...net].flatMap(([from, ends]) => [...ends].filter((to) => owner.get(from).get(to) === owner.get(to).get(from)).map((to) => [from, to]));
    if (!bridges.length) return assemble(rings).map((polygon) => ({ polygon, middle: middleOf(polygon) }));
    for (const [from, to] of bridges) {
      net.get(from).delete(to);
      if (!net.get(from).size) net.delete(from);
    }
    trim(net);
  }
}

/** 目を集めて、境を消した面の一覧にする（となり合う目の境は、向きが逆の2本の辺になっているので、打ち消し合う） */
function dissolve(cells) {
  const edges = new Map();
  for (const ring of cells.flatMap(({ polygon }) => polygon)) {
    ring.forEach((to, i) => {
      if (!i) return;
      const from = ring[i - 1];
      if (edges.get(to)?.delete(from)) { if (!edges.get(to).size) edges.delete(to); } else if (edges.has(from)) edges.get(from).add(to); else edges.set(from, new Set([to]));
    });
  }
  return assemble(trace(edges));
}

// ---- 面 ----

/** 面の一覧を、1つにまとめる → 面の一覧（離れているものは、別の面のまま） */
export const unitePolygons = (polygons) => dissolve(cellsOf(polygons.flat()).filter(({ middle }) => polygons.some((polygon) => insidePolygon(middle, polygon))));

/** 面を線で切る → 切れた面の一覧（切れなければ、もとの面だけ） */
export function splitPolygon(polygon, line) {
  const cut = (lines) => cellsOf(lines).filter(({ middle }) => insidePolygon(middle, polygon)).map((cell) => cell.polygon), pieces = cut([...polygon, line]);
  return pieces.length > 1 && pieces.length > cut(polygon).length ? pieces : [polygon];      // もとの面が、はじめから目に分かれている（8の字など）こともある
}

/** 面を輪の形にくり抜く → { rest（残った面の一覧）, hole（くり抜いた所の面の一覧） }。輪が、面からはみ出しているか、もとからある穴に掛かっていれば null */
export function punchPolygon(polygon, ring) {
  const cells = cellsOf([...polygon, ring]), hole = cells.filter(({ middle }) => insideRing(middle, ring)), rest = cells.filter((cell) => !hole.includes(cell) && insidePolygon(cell.middle, polygon));
  if (!hole.length || !rest.length || !hole.every(({ middle }) => insidePolygon(middle, polygon))) return null;
  return { rest: dissolve(rest), hole: dissolve(hole) };
}

/** 面の一覧（1つの地物）の、穴の輪 ring をふさぐ → 面の一覧。穴の中に島（同じ地物の、別の面）があれば、ふさいだ面に入るので取り除く */
export const closeHole = (polygons, ring) => polygons.filter((polygon) => polygon.includes(ring) || !insideRing(middleOf(polygon), ring)).map((polygon) => polygon.filter((each) => each !== ring));

// ---- 線 ----

/** 折れ線を、線 cutter と出会う所で切る → 折れ線の一覧（切れなければ、もとの線だけ）。輪になった線は、始点では切らないので、2か所以上で出会うと分かれる */
export function splitLine(line, cutter) {
  const nodes = new Nodes(), segments = segmentsOf(line, nodes), blades = segmentsOf(cutter, nodes), met = new Set(segments.flatMap((segment) => blades.flatMap((blade) => meet(segment, blade, nodes))));
  const pieces = [[segments[0]?.a]], last = segments.at(-1);
  for (const segment of segments) {
    for (const point of stopsOf(segment).slice(1)) {
      pieces.at(-1).push(point);
      if (met.has(point) && !(segment === last && point === segment.b)) pieces.push([point]);
    }
  }
  if (pieces.length > 1 && segments[0].a === last.b && !met.has(last.b)) pieces[0] = [...pieces.pop(), ...pieces[0].slice(1)];
  return pieces.length > 1 ? pieces : [line];
}

/** 端と端が出会う線を、つないで1本にする → 折れ線の一覧（3本以上が集まる所では、つながない） */
export function joinLines(lines) {
  const nodes = new Nodes(), parts = lines.map((line) => [nodes.at(line[0]), ...line.slice(1, -1), nodes.at(line.at(-1))]);
  for (;;) {
    const ends = new Map();
    for (const part of parts) for (const end of [part[0], part.at(-1)]) ends.set(end, [...(ends.get(end) ?? []), part]);
    const joint = [...ends].find(([, [one, other, ...more]]) => other && one !== other && !more.length);
    if (!joint) return parts;
    const [point, [first, second]] = joint;
    parts.splice(parts.indexOf(second), 1);
    parts[parts.indexOf(first)] = first.at(-1) === point ? [...first, ...(second[0] === point ? second : second.toReversed()).slice(1)]
      : [...(second.at(-1) === point ? second : second.toReversed()), ...first.slice(1)];       // 向きは、先の線に合わせる
  }
}
