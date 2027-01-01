/**
 * 線と面を、描くための数字の並びにする計算。画面の部品は使わないので、裏側（shape-worker.js）でも動く。
 *  輪や折れ線の一覧 loops = { isClosed（面の輪か）, points（x, y, x, y…：描画用の原点からの、東へ・北へ m）, ends（それぞれの、終わりの次の点の番号）, rings（面ごとの、輪の数。線では null） }
 *  面の輪は、始点を終わりにくり返さない。
 */
import * as THREE from '../../lib/three.min.js';
import { linesOf } from '../core/geometry.js';

/** 図形の一覧 → loops。origin：描画用の座標の原点 */
export function gather(geometry, shapes, { e, n }) {
  const isClosed = geometry === 'polygon', lines = shapes.flatMap((shape) => linesOf(geometry, shape)), ends = new Uint32Array(lines.length);
  const countOf = (line) => {                          // 始点と同じ点が、終わりに続いていれば、除く
    let count = line.length;
    if (isClosed) while (count > 1 && line[count - 1][0] === line[0][0] && line[count - 1][1] === line[0][1]) count--;
    return count;
  };
  const total = lines.reduce((sum, line, k) => (ends[k] = sum + countOf(line)), 0), points = new Float64Array(total * 2);
  let at = 0;
  lines.forEach((line, k) => {
    for (let i = 0; at < ends[k] * 2; i++) { points[at++] = line[i][0] - e; points[at++] = line[i][1] - n; }
  });
  return { isClosed, points, ends, rings: isClosed ? Uint32Array.from(shapes.flatMap((shape) => shape.map((polygon) => polygon.length))) : null };
}

/**
 * 1辺 cell m の升目に分けて、同じ升に続けて入る頂点を、1つに減らす。残すのは、升の真ん中に一番近い、もとの頂点。
 * どちら回りにたどっても同じ点が残るので、となり合う面の境に、隙間も重なりもできない。升より小さな面や線も、消さずに、広がりの分かる点だけにして残す
 */
function thin({ points, ends, ...rest }, cell) {
  const { isClosed } = rest, kept = new Float64Array(points.length), cut = new Uint32Array(ends.length);
  let at = 0, from = 0;
  const keep = (i) => { kept[at++] = points[i * 2]; kept[at++] = points[i * 2 + 1]; };
  const row = (v) => Math.floor(v / cell), isNext = (i, j) => row(points[i * 2]) !== row(points[j * 2]) || row(points[i * 2 + 1]) !== row(points[j * 2 + 1]);
  const offset = (i) => { const x = points[i * 2] / cell, y = points[i * 2 + 1] / cell; return (x - Math.floor(x) - 0.5) ** 2 + (y - Math.floor(y) - 0.5) ** 2; };
  for (const [k, to] of ends.entries()) {
    const start = at, count = to - from;
    let first = from;
    if (isClosed) {                                    // 輪は、升の変わり目からたどり始める
      first++;
      while (first < to && !isNext(first - 1, first)) first++;
    }
    if (first < to) {
      let best = first, least = offset(first), before = first;
      for (let s = 1; s < count; s++) {
        const i = first + s < to ? first + s : first + s - count, own = offset(i);
        if (isNext(before, i)) { keep(best); best = i; least = own; } else if (own < least) { best = i; least = own; }
        before = i;
      }
      keep(best);
      if (!isClosed) {                                 // 線の両端は、動かさない
        kept.set(points.subarray(from * 2, from * 2 + 2), start);
        if (at - start > 2) at -= 2;
        keep(to - 1);
      }
    }
    if (isClosed && at - start < 6) {                  // 升にうもれる、小さな面
      const most = [from, from, from, from];
      for (let i = from; i < to; i++) {
        if (points[i * 2] < points[most[0] * 2]) most[0] = i;
        if (points[i * 2 + 1] < points[most[1] * 2 + 1]) most[1] = i;
        if (points[i * 2] > points[most[2] * 2]) most[2] = i;
        if (points[i * 2 + 1] > points[most[3] * 2 + 1]) most[3] = i;
      }
      at = start;
      [...new Set(most)].sort((a, b) => a - b).forEach(keep);
    }
    cut[k] = at / 2;
    from = to;
  }
  return { ...rest, points: kept.slice(0, at), ends: cut };
}

/** 面の輪を三角形に分ける → { points, ends, rings（輪の向きを、外側は反時計回り、穴は時計回りにそろえたもの）, index（三角形の頂点の番号） } */
function triangulate({ points: given, ends, rings }) {
  const points = given.slice(), index = [];
  let loop = 0;
  for (const count of rings) {
    const first = loop ? ends[loop - 1] : 0, loops = [];
    for (let k = 0; k < count; k++, loop++) {
      const from = loop ? ends[loop - 1] : 0, to = ends[loop], x0 = given[from * 2], y0 = given[from * 2 + 1];
      let area = 0;
      for (let i = from + 1; i + 1 < to; i++) area += (given[i * 2] - x0) * (given[i * 2 + 3] - y0) - (given[i * 2 + 2] - x0) * (given[i * 2 + 1] - y0);
      if ((area > 0) !== !k) for (let i = from, j = to - 1; i < to; i++, j--) { points[i * 2] = given[j * 2]; points[i * 2 + 1] = given[j * 2 + 1]; }
      loops.push(Array.from({ length: to - from }, (_, i) => new THREE.Vector2(points[(from + i) * 2], points[(from + i) * 2 + 1])));
    }
    const all = loops.flat();
    for (const [a, b, c] of THREE.ShapeUtils.triangulateShape(loops[0], loops.slice(1))) {
      const p = all[a], q = all[b], r = all[c], isLeft = (q.x - p.x) * (r.y - p.y) - (r.x - p.x) * (q.y - p.y) > 0;
      index.push(first + a, first + (isLeft ? b : c), first + (isLeft ? c : b));
    }
  }
  return { points, ends, rings, index: Uint32Array.from(index) };
}

/** 輪や折れ線の、辺ごとに visit(始まりの点の番号, 終わりの点の番号) */
function eachEdge({ isClosed, ends }, visit) {
  let from = 0;
  for (const to of ends) {
    for (let i = from + 1; i < to; i++) visit(i - 1, i);
    if (isClosed && to > from) visit(to - 1, from);
    from = to;
  }
}
const edgeCount = ({ isClosed, ends }) => { let count = 0; eachEdge({ isClosed, ends }, () => count++); return count; };
const lengthAt = ({ points }, a, b) => Math.hypot(points[b * 2] - points[a * 2], points[b * 2 + 1] - points[a * 2 + 1]);

/** 辺の長さの合計 m */
export function lengthOf(loops) {
  let total = 0;
  eachEdge(loops, (a, b) => { total += lengthAt(loops, a, b); });
  return total;
}

/** 平らな線：辺ごとの両端 { aFrom, aTo }（x, 高さ, z） */
function flatLines(loops) {
  const { points } = loops, count = edgeCount(loops), aFrom = new Float32Array(count * 3), aTo = new Float32Array(count * 3);
  let at = 0;
  eachEdge(loops, (a, b) => {
    aFrom[at] = points[a * 2]; aFrom[at + 2] = -points[a * 2 + 1];
    aTo[at] = points[b * 2]; aTo[at + 2] = -points[b * 2 + 1];
    at += 3;
  });
  return { aFrom, aTo };
}

/** 平らな面 { position, index } */
function flatFill({ points, index }) {
  const position = new Float32Array(points.length / 2 * 3);
  for (let i = 0; i < points.length / 2; i++) { position[i * 3] = points[i * 2]; position[i * 3 + 2] = -points[i * 2 + 1]; }
  return { position, index };
}

/**
 * 描く形のもとを作る。cell：この長さより細かい違いを省く m（0 なら、もとのまま）、isFlat：2D 用か、isFilled：塗りも作るか
 * → 2D 用は、そのまま描ける { line, fill }。3D 用は、地面に載せる前の { line（loops）, fill（triangulate の結果） }。fill は、塗らないときは null
 */
export function shapeOf(loops, { cell, isFlat, isFilled }) {
  const kept = cell ? thin(loops, cell) : loops, fill = isFilled && kept.isClosed ? triangulate(kept) : null;
  return isFlat ? { line: flatLines(kept), fill: fill && flatFill(fill) } : { line: kept, fill };
}

/** shapeOf の結果の、写さずに渡せる部分 */
export const partsToMove = ({ line, fill }) => [...new Set([...Object.values(line), ...Object.values(fill ?? {})].filter(ArrayBuffer.isView).map(({ buffer }) => buffer))];

/** 線を、長さ step ごとに区切って、地面に載せる → 両端の並び { aFrom, aTo }。heightAt(x, y) → 高さ（地面のない所は floor） */
export function drapeLines(loops, heightAt, step, floor) {
  const { points } = loops, piecesIn = (a, b) => Math.max(1, Math.ceil(lengthAt(loops, a, b) / step));
  let count = 0, at = 0, last = null, end = -1;        // last：前の点 [x, 高さ, z]、end：その番号
  eachEdge(loops, (a, b) => { count += piecesIn(a, b); });
  const aFrom = new Float32Array(count * 3), aTo = new Float32Array(count * 3), place = (x, y) => [x, heightAt(x, y), -y];
  eachEdge(loops, (a, b) => {
    const x0 = points[a * 2], y0 = points[a * 2 + 1], dx = points[b * 2] - x0, dy = points[b * 2 + 1] - y0, pieces = piecesIn(a, b);
    if (a !== end) last = place(x0, y0);
    for (let k = 1; k <= pieces; k++) {
      const next = place(x0 + dx * k / pieces, y0 + dy * k / pieces);
      if ((last[1] === floor) === (next[1] === floor)) {      // ラスタの縁では、下の面まで縦に落ちる線を描かない
        aFrom.set(last, at);
        aTo.set(next, at);
        at += 3;
      }
      last = next;
    }
    end = b;
  });
  return { aFrom: aFrom.slice(0, at), aTo: aTo.slice(0, at) };
}

/** 面を、上下のふたと側面のある柱にする（表が外側を向く） → { position, aEnd（上なら 1、底なら -1）, index }。spanOf(外側の輪の点 [[x, y]…]) → [底, 上] の標高 */
export function columnsOf({ points, ends, rings, index }, spanOf) {
  const count = points.length / 2, position = new Float32Array(count * 6), aEnd = new Float32Array(count * 2).fill(1, 0, count).fill(-1, count), faces = new Uint32Array(index.length * 2 + count * 6);
  let loop = 0, at = 0;
  for (const size of rings) {
    const from = loop ? ends[loop - 1] : 0, outer = Array.from({ length: ends[loop] - from }, (_, i) => [points[(from + i) * 2], points[(from + i) * 2 + 1]]), [bottom, top] = spanOf(outer);
    loop += size;
    for (let i = from; i < ends[loop - 1]; i++) {
      position.set([points[i * 2], top, -points[i * 2 + 1]], i * 3);
      position.set([points[i * 2], bottom, -points[i * 2 + 1]], (count + i) * 3);
    }
  }
  for (let i = 0; i < index.length; i += 3, at += 6) faces.set([index[i], index[i + 1], index[i + 2], count + index[i], count + index[i + 2], count + index[i + 1]], at);
  eachEdge({ isClosed: true, ends }, (a, b) => { faces.set([a + count, b + count, b, a + count, b, a], at); at += 6; });
  return { position, aEnd, index: faces };
}
