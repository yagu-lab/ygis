/**
 * 図形を重ねる計算に、どの地物を渡すかを決める（overlay-job.js で使う）。
 *  相手の地物に、囲む範囲が届かない地物は、結果に関わらないので、渡さない。町全体のような大きなデータでも、狭い枠で切り抜くなら、枠のまわりの地物だけの計算で済む。
 *  それでも頂点が多いときは、1回の計算がメモリに収まるように、場所の近いものどうしの組に分ける。
 */
import { Finder } from '../analysis/relations.js';
import { isPlane, isSameFrame, transformer, zoneFor } from '../core/crs.js';
import { growBox, linesOf } from '../core/geometry.js';
import { pointCount } from '../core/pack.js';
import { TOUCH } from '../core/topology.js';
import { epsgOf } from './areas.js';

const BATCH_POINTS = 1.5e6;                      // 1回に計算する頂点の数のめやす（これより多ければ、組に分ける）
const LOOSE = 1e-3;                              // 範囲を別の座標系に変換するとき、縁がわずかに曲がる分の余裕（範囲の大きさに対する割合）

/** 計算に使う座標系 { epsgs：入力ごとの座標系, out：書き出す座標系（1つ目の入力と同じ）, plane：計算に使う平面直角座標系 } */
function frameOf(sources, project) {
  const layers = sources.map(({ layers: [layer] }) => layer), known = layers.map(({ epsg }) => epsg).find(Boolean) ?? project.epsg, epsgs = layers.map((layer) => epsgOf(layer, known)), [out] = epsgs;
  return { epsgs, out, plane: [out, project.epsg].find(isPlane) ?? zoneFor(layers[0].sourceExtent, out) };
}

/** 範囲を、別の座標系に変換する（角と、辺の真ん中を変換して、囲む） */
function convertBox([west, south, east, north], convert) {
  const [x, y] = [(west + east) / 2, (south + north) / 2], box = growBox([[west, south], [x, south], [east, south], [east, y], [east, north], [x, north], [west, north], [west, y]].map(convert)), spare = Math.max(box[2] - box[0], box[3] - box[1]) * LOOSE;
  return [box[0] - spare, box[1] - spare, box[2] + spare, box[3] + spare];
}

/** 入力の地物の、番号・頂点の数・囲む範囲（座標系 plane） */
function itemsOf({ layers: [{ geometry }], features }, epsg, plane) {
  const convert = transformer(epsg, plane), isSame = isSameFrame(epsg, plane);
  return features.flatMap(({ source: shape }, index) => {
    if (!shape) return [];
    const box = geometry === 'point' ? growBox(shape) : linesOf(geometry, shape).reduce((all, line) => growBox(line, all), undefined);
    return [{ index, points: pointCount(geometry, shape), box: isSame ? box : convertBox(box, convert) }];
  });
}

/** 2つの範囲の中の点どうしの、一番遠い場合の距離 */
const farthest = (a, b) => Math.hypot(Math.max(a[2] - b[0], b[2] - a[0]), Math.max(a[3] - b[1], b[3] - a[1]));

/** items のそれぞれに、others のうち、関わりうるものの一覧 met を付ける（1つもないものは除く）。reach・twins：planPairs と同じ。一番近いものを探すときは、それより遠いことが、範囲だけで分かるものを除く */
function matched(items, others, reach, twins) {
  const finder = new Finder(others);
  return items.flatMap((item) => {
    const isOther = ({ index }) => twins?.[item.index] !== index, met = [], widest = reach ?? 0;
    const near = widest && (finder.nearest(item.box, widest, (other, best) => (isOther(other) ? Math.min(best, farthest(item.box, other.box)) : best))?.gap ?? widest);
    finder.some(item.box, near + TOUCH, (other) => { met.push(other); });
    return met.some(isOther) ? [{ ...item, met }] : [];
  });
}

const totalOf = (items) => items.reduce((sum, { points }) => sum + points, 0);
/** 番号の順の一覧 */
const indexesOf = (items) => Array.from(items, ({ index }) => index).sort((a, b) => a - b);

/** 1つ目の入力の地物を、頂点の数が BATCH_POINTS くらいまでの組に分ける → [[1つ目の地物の集まり, 相手の地物の集まり]…] */
function batchesOf(items) {
  const whole = new Set(items.flatMap(({ met }) => met));
  if (!items.length) return [];
  if (totalOf(items) + totalOf([...whole]) <= BATCH_POINTS) return [[items, whole]];
  const batches = [];
  let count = Infinity;
  for (const item of new Finder(items).list) {                   // 場所の近い順
    const fresh = () => item.met.filter((other) => !batches.at(-1)?.[1].has(other));
    if (count + item.points + totalOf(fresh()) > BATCH_POINTS) { batches.push([[], new Set()]); count = 0; }
    count += item.points + totalOf(fresh());
    batches.at(-1)[0].push(item);
    fresh().forEach((other) => batches.at(-1)[1].add(other));
  }
  return batches;
}

/**
 * 2つの入力（'source' の値）の、計算の進め方を決める
 * isUnion：重ならない地物も結果に残すか、reach：一番近いものを探すとき、その距離の上限 m、twins：同じデータどうしのとき、1つ目の入力の番号 → 2つ目の入力の中の、同じ地物の番号（自分自身とは、結び付けない）
 * → { epsgs, out, plane（frameOf）, batches：[[1つ目の地物の番号…], [2つ目の…]] の一覧, most：1回に計算する頂点の数の、最大, rest：計算に渡さずに、そのまま結果に残す地物の番号 [[1つ目の…], [2つ目の…]] }
 */
export function planPairs(sources, project, { isUnion = false, reach = null, twins = null } = {}) {
  const frame = frameOf(sources, project), [items, others] = sources.map((source, i) => itemsOf(source, frame.epsgs[i], frame.plane)), pairs = matched(items, others, reach, twins);
  const whole = [pairs, [...new Set(pairs.flatMap(({ met }) => met))]], batches = !isUnion ? batchesOf(pairs) : pairs.length ? [whole] : [];          // 2つ目の残りを集めるには、重なる1つ目がすべて要るので、ユニオンは組に分けられない
  const rest = [items, others].map((list, i) => { const used = new Set(whole[i].map(({ index }) => index)); return isUnion ? list.flatMap(({ index }) => (used.has(index) ? [] : [index])) : []; });
  return { ...frame, batches: batches.map((sides) => sides.map(indexesOf)), most: Math.max(0, ...batches.map((sides) => sides.reduce((sum, side) => sum + totalOf([...side]), 0))), rest };
}

/** 入力が1つだけのとき（バッファー）の、計算の進め方。いつも、まとめて1回で計算する */
export function planOne(source, project) {
  const frame = frameOf([source], project), items = itemsOf(source, frame.epsgs[0], frame.plane);
  return { ...frame, batches: [[source.features.map((_, i) => i)]], most: totalOf(items), rest: [[]] };
}
