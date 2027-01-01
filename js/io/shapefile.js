/**
 * シェイプファイル（.shp・.shx）の読み書き。属性は dbf.js。
 *  図形の持ち方（アプリ共通）：
 *   点 point　 … [[x, y], …]（ふつうは1点）
 *   線 line　　… [[[x, y], …], …]（ふつうは1本）
 *   面 polygon … [[外側の輪, 穴の輪, …], …]（ふつうは1つ。輪の始点と終点は同じ点）
 */
import { insideTester, signedArea } from '../core/geometry.js';
import { Problem } from '../core/problem.js';

const KINDS = { 1: 'point', 8: 'point', 3: 'line', 5: 'polygon' };
const CODES = { point: 1, line: 3, polygon: 5 };

/** .shp を読む → { geometry, shapes: [図形（空なら null）], extra（図形に付いている、x・y 以外の値：'Z' 高さ、'M' 計測値、'' なし）, isBroken（途中で切れているなど、読み取れない図形があるか） } */
export function readShp(buffer) {
  const view = new DataView(buffer);
  if (buffer.byteLength < 100 || view.getInt32(0) !== 9994) throw new Problem('シェイプファイル（.shp）として読み取れません。壊れている可能性があります。');
  const code = view.getInt32(32, true), geometry = KINDS[code % 10];
  if (!geometry || code > 28) throw new Problem('この種類のシェイプファイル（立体の面など）には対応していません。');
  const shapes = [];
  let isBroken = view.getInt32(24) * 2 > buffer.byteLength;            // 見出しに書いてある長さより、短い
  for (let at = 100; at + 12 <= buffer.byteLength;) {
    const length = view.getInt32(at + 4) * 2, isCut = length < 0 || at + 8 + length > buffer.byteLength, shape = isCut ? undefined : readShape(view, at + 8, length);
    shapes.push(shape ?? null);
    isBroken ||= shape === undefined;
    if (isCut) break;
    at += 8 + length;
  }
  return { geometry, shapes, extra: code > 20 ? 'M' : code > 10 ? 'Z' : '', isBroken };
}

/** 1つ分の図形。空なら null、点の数などの記録が合わず、読み取れなければ undefined */
function readShape(view, at, length) {
  if (length < 20) return null;                                        // 空の図形（種類の番号 0）など
  const kind = view.getInt32(at, true) % 10;
  if (kind === 1) return [[view.getFloat64(at + 4, true), view.getFloat64(at + 12, true)]];
  if (![3, 5, 8].includes(kind)) return null;
  if (length < 44) return undefined;
  const parts = kind === 8 ? 0 : view.getInt32(at + 36, true), total = view.getInt32(at + (kind === 8 ? 36 : 40), true), base = at + (kind === 8 ? 40 : 44) + parts * 4;
  if (parts < 0 || total < 0 || base + total * 16 > at + length) return undefined;
  const numbers = new Float64Array(view.buffer.slice(base, base + total * 16));            // 点が何百万個あっても速いように、まとめて取り出す
  const points = (from, to) => { const list = []; for (let i = from; i < to; i++) list.push([numbers[i * 2], numbers[i * 2 + 1]]); return list; };
  if (kind === 8) return keep(points(0, total));
  const starts = Array.from({ length: parts }, (_, i) => view.getInt32(at + 44 + i * 4, true));
  if (starts.some((start, i) => start < 0 || start > (starts[i + 1] ?? total))) return undefined;
  const lines = starts.map((start, i) => points(start, starts[i + 1] ?? total));
  if (kind === 3) return keep(lines.filter((line) => line.length > 1));
  return keep(groupRings(lines.filter((ring) => ring.length > 3)));
}
const keep = (list) => (list.length ? list : null);

/** 輪の並びを、外側の輪とその中の穴に組み分ける。外側は時計回り、穴は反時計回り（.shp の決まり） */
function groupRings(rings) {
  if (rings.length < 2) return rings.map((ring) => [ring]);
  const areas = rings.map(signedArea);
  const outward = areas.some((a) => a < 0) ? -1 : 1;     // すべて逆回りで書かれたファイルにも合わせる
  const polygons = [], outers = [];                      // outers：外側の輪。小さい順に並べて、穴を、それを囲む一番小さい輪に付ける
  const add = (list) => {
    for (const [ring, area] of list) { const polygon = [ring]; polygons.push(polygon); outers.push({ polygon, size: Math.abs(area), holds: null }); }
    outers.sort((a, b) => a.size - b.size);
  };
  add(rings.flatMap((ring, i) => (areas[i] * outward > 0 ? [[ring, areas[i]]] : [])));
  rings.forEach((ring, i) => {
    if (areas[i] * outward > 0) return;
    const probe = ring.filter((_, k) => k % Math.ceil(ring.length / 9) === 0);      // 縁が接していても迷わないよう、数点の多数決で決める
    const owner = outers.find((outer) => probe.filter(outer.holds ??= insideTester(outer.polygon[0])).length * 2 > probe.length);
    if (owner) owner.polygon.push(ring); else add([[ring, areas[i]]]);
  });
  return polygons;
}

/** 図形の一覧から .shp と .shx を作る → { shp, shx }（Uint8Array） */
export function writeShp(geometry, shapes) {
  const code = CODES[geometry], multi = geometry === 'point' && shapes.some((s) => s?.length > 1);
  const type = multi ? 8 : code;
  const bodies = shapes.map((shape) => (shape ? encodeShape(geometry, type, shape) : new DataView(new ArrayBuffer(4))));
  const total = 100 + bodies.reduce((sum, body) => sum + 8 + body.byteLength, 0);
  const shp = new Uint8Array(total), shx = new Uint8Array(100 + bodies.length * 8);
  const out = new DataView(shp.buffer), index = new DataView(shx.buffer);
  const box = [Infinity, Infinity, -Infinity, -Infinity];
  shapes.forEach((shape) => shape?.flat(geometry === 'point' ? 0 : geometry === 'line' ? 1 : 2).forEach(([x, y]) => {
    box[0] = Math.min(box[0], x); box[1] = Math.min(box[1], y); box[2] = Math.max(box[2], x); box[3] = Math.max(box[3], y);
  }));
  for (const [view, size] of [[out, total], [index, shx.length]]) {
    view.setInt32(0, 9994);
    view.setInt32(24, size / 2);
    view.setInt32(28, 1000, true);
    view.setInt32(32, type, true);
    box.forEach((v, i) => view.setFloat64(36 + i * 8, Number.isFinite(v) ? v : 0, true));
  }
  let at = 100;
  bodies.forEach((body, i) => {
    index.setInt32(100 + i * 8, at / 2);
    index.setInt32(104 + i * 8, body.byteLength / 2);
    out.setInt32(at, i + 1);
    out.setInt32(at + 4, body.byteLength / 2);
    shp.set(new Uint8Array(body.buffer), at + 8);
    at += 8 + body.byteLength;
  });
  return { shp, shx };
}

function encodeShape(geometry, type, shape) {
  if (type === 1) {
    const view = new DataView(new ArrayBuffer(20));
    view.setInt32(0, 1, true);
    view.setFloat64(4, shape[0][0], true);
    view.setFloat64(12, shape[0][1], true);
    return view;
  }
  // 面は、外側の輪を時計回り・穴を反時計回りにそろえる
  const parts = geometry === 'point' ? [shape] : geometry === 'line' ? shape
    : shape.flatMap((polygon) => polygon.map((ring, i) => ((signedArea(ring) < 0) === (i === 0) ? ring : ring.toReversed())));
  const points = parts.flat(), head = type === 8 ? 40 : 44 + parts.length * 4;
  const view = new DataView(new ArrayBuffer(head + points.length * 16));
  const x = points.map((p) => p[0]), y = points.map((p) => p[1]);
  const least = (list) => list.reduce((a, b) => Math.min(a, b)), most = (list) => list.reduce((a, b) => Math.max(a, b));
  view.setInt32(0, type, true);
  [least(x), least(y), most(x), most(y)].forEach((v, i) => view.setFloat64(4 + i * 8, v, true));
  if (type === 8) view.setInt32(36, points.length, true);
  else {
    view.setInt32(36, parts.length, true);
    view.setInt32(40, points.length, true);
    let start = 0;
    parts.forEach((part, i) => { view.setInt32(44 + i * 4, start, true); start += part.length; });
  }
  points.forEach(([px, py], i) => {
    view.setFloat64(head + i * 16, px, true);
    view.setFloat64(head + i * 16 + 8, py, true);
  });
  return view;
}
