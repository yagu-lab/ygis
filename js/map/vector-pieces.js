/**
 * 線と面の地物を、場所の近いものどうしのかたまり（Piece）に分けて、それぞれの描く形を持つ（vector-painter.js で使う）。
 *  地物の頂点が多いレイヤでは、画面に見えている所だけを、いまの縮尺で見分けられる細かさに間引いて、裏側で作る（QGIS の「地物の単純化」と同じ考え方）。
 *  間引くのは、描く形だけ。計測・編集・書き出しには、いつも、もとの頂点を使う。
 */
import * as THREE from '../../lib/three.min.js';
import { growBox, linesOf } from '../core/geometry.js';
import { pointCount } from '../core/pack.js';
import { columnsOf, drapeLines, gather, lengthOf } from './vector-shapes.js';

const MODES = ['flat', 'draped'];      // 2D 用と 3D 用
const LARGE = 1e5;                     // 頂点がこれより多ければ、かたまりに分けて、裏側で作る
const PIECE_POINTS = 6e4;              // 1つのかたまりの、頂点の数の目安
const DEEPEST = 24;                    // かたまりに分けるときに、場所を半分にしていく回数の上限
const SPARE = 2;                       // いまの縮尺に要る細かさの、2 の何乗倍まで細かい形なら、作り直さずに使うか
const RECENT_MS = 3000;                // 使ってからこれだけの間は、形を片づけない（印刷レイアウトで、縮尺の違うマップフレームを並べて描くとき、作り直しをくり返さないように）
const MAX_SEGMENTS = 400000;           // 3D の線を区切る数の上限
const PROBES = 6;                      // 面の範囲にラスタのない所がないか、縦横この数の点で調べる
const SAMPLES = 50;                    // 辺の長さの見当をつけるのに見る、地物と辺の数

/** 同じ四角形を、並びの数だけ描く形。lists：名前 → 値の並び（1つあたり数値3つ。違うものは sizes に書く） */
export function instanced(lists, sizes = {}) {
  const geometry = new THREE.InstancedBufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute([0, -1, 0, 1, -1, 0, 1, 1, 0, 0, 1, 0], 3));
  geometry.setIndex([0, 1, 2, 0, 2, 3]);
  for (const [name, list] of Object.entries(lists)) {
    const size = sizes[name] ?? 3;
    geometry.setAttribute(name, new THREE.InstancedBufferAttribute(list instanceof Float32Array ? list : new Float32Array(list), size));
    geometry.instanceCount = list.length / size;
  }
  return geometry;
}

/** 三角形の集まり */
function solid({ position, aEnd, index }) {
  const geometry = new THREE.BufferGeometry(), count = position.length / 3;
  geometry.setAttribute('position', new THREE.BufferAttribute(position, 3));
  if (aEnd) geometry.setAttribute('aEnd', new THREE.BufferAttribute(aEnd, 1));
  geometry.setIndex(new THREE.BufferAttribute(count > 65535 ? index : Uint16Array.from(index), 1));
  return geometry;
}

/** 面の範囲の、表面の [最低, 最高] の標高。ラスタのない所が含まれるときは、下の面の高さ floor まで広げる */
function spanOf(outer, surface, floor) {
  const box = growBox(outer), [west, south, east, north] = box;
  const ranges = surface.rasters.map((raster) => raster.boundsWithin(box)).filter(Boolean);
  const probes = Array.from({ length: PROBES ** 2 }, (_, i) => [
    west + (east - west) * (i % PROBES) / (PROBES - 1), south + (north - south) * Math.floor(i / PROBES) / (PROBES - 1)]);
  const covered = ranges.length && [...outer, ...probes].every(([x, y]) => surface.heightAt(x, y) !== null);
  return [Math.min(covered ? Infinity : floor, ...ranges.map((r) => r[0])), Math.max(floor, ...ranges.map((r) => r[1]))];
}

/** 描く形のひとかたまり。同じ見た目で描く、場所の近い地物の集まり */
class Piece {
  levels = { flat: [], draped: [] };   // 2D 用と 3D 用の形 { cell（省いた違いの大きさ m。0 は、もとのまま）, isFilled（塗りもあるか）, isOld（編集する前の形か）, used（最後に見せた時刻）, line, fill（BufferGeometry か null）, meshes（vector-painter.js で使う） }
  isOrdered = false;                   // 裏側に頼んでいるところか
  arrived = null;                      // 裏側から届いて、まだ形にしていないもの { mode, cell, isFilled, shape }
  #edgeLength = null;

  /** key：見分けるための名前、part・look：描き方（vector-painter.js の部と、材質の名前）、features：地物 */
  constructor({ features, ...given }, geometry, origin) {
    const box = features.reduce((all, { box: own, shape }) => { const [west, south, east, north] = own ?? growBox(shape.flat(geometry === 'line' ? 1 : 2)); return growBox([[west, south], [east, north]], all); }, undefined);
    Object.assign(this, given, { geometry, origin, shapes: features.map(({ shape }) => shape), box: [box[0] - origin.e, origin.n - box[3], box[2] - origin.e, origin.n - box[1]] });        // box：描画用の座標での範囲 [左, 奥, 右, 手前]
  }

  /** 同じ形のものか（other：編集する前の、同じ名前のかたまり） */
  isSame({ shapes }) { return shapes.length === this.shapes.length && this.shapes.every((shape, i) => shape === shapes[i]); }

  /** 辺の長さの平均の見当 m（これより小さい違いを省いても、頂点は減らない） */
  get #edge() {
    return this.#edgeLength ??= (() => {
      const step = Math.ceil(this.shapes.length / SAMPLES), lines = this.shapes.filter((_, i) => i % step === 0).map((shape) => linesOf(this.geometry, shape).find((line) => line.length).slice(0, SAMPLES));
      const length = lines.reduce((sum, line) => line.reduce((all, [x, y], i) => (i ? all + Math.hypot(x - line[i - 1][0], y - line[i - 1][1]) : all), sum), 0);
      return length / lines.reduce((sum, line) => sum + line.length, 0);
    })();
  }

  /** limit m までの違いを省いてよいときの、省く大きさ（0 なら、もとのまま） */
  cellFor(limit) { return limit < Math.max(this.#edge, 1e-3) ? 0 : 2 ** Math.floor(Math.log2(limit)); }

  /** いまある形のうち、省く大きさが cell に一番近いもの → { level（1つもなければ undefined）, isFine：それで足りるか } */
  choose(mode, cell, isFilled) {
    const sizeOf = (own) => Math.log2(Math.max(own, this.#edge, 1e-3)), wanted = sizeOf(cell);
    let level, least = Infinity;
    for (const each of this.levels[mode]) {
      const gap = sizeOf(each.cell) - wanted, badness = (gap > 0 ? gap * 2 : Math.max(0, -gap - SPARE)) + (each.isOld ? 50 : 0) + (isFilled && !each.isFilled ? 100 : 0);        // 粗すぎるもの・細かすぎるもの・編集する前のもの・塗りのないものは、後回し
      if (badness < least) [level, least] = [each, badness];
    }
    return { level, isFine: !least };
  }

  /** いま作る形のもと（vector-shapes.js の loops） */
  gather() { return gather(this.geometry, this.shapes, this.origin); }

  /** shape（vector-shapes.js の shapeOf の結果）を、描ける形にして加える。いちばん粗いもの（縮小したときに使う）と、使ったばかりのもののほかは、片づける → 加えたもの。mode：'flat'（2D 用）か 'draped'（3D 用）、surface・floor：3D で載せる地面と、地面のない所の高さ、step：線を区切る長さ（省くと、ここで決める） */
  add({ mode, cell, isFilled, shape: { line, fill } }, { surface, floor, step }) {
    const now = performance.now(), level = { cell, isFilled, used: now, meshes: [] };
    if (mode === 'flat') Object.assign(level, { line: instanced(line), fill: fill && solid(fill) });
    else {
      const { e, n } = this.origin, heightAt = (x, y) => surface.heightAt(x + e, y + n) ?? floor;
      level.line = instanced(drapeLines(line, heightAt, Math.max(step ?? this.stepOn(surface, lengthOf(line)), cell), floor));
      level.fill = fill && solid(columnsOf(fill, (outer) => spanOf(outer.map(([x, y]) => [x + e, y + n]), surface, floor)));
    }
    const fresh = this.levels[mode].filter(({ isOld }) => !isOld), widest = Math.max(...fresh.map((each) => each.cell)), kept = fresh.filter((each) => each.cell !== cell && each.isFilled >= isFilled && (now - each.used < RECENT_MS || (each.cell === widest && each.cell > cell)));
    this.levels[mode].filter((each) => !kept.includes(each)).forEach(discard);
    this.levels[mode] = [...kept, level];
    return level;
  }

  /** 地面に載せる線を区切る長さ：ラスタのセルの長さ（線がとても長いときは粗め）。length：線の長さの合計 m */
  stepOn(surface, length) { return surface.exists ? Math.max(Math.min(...surface.rasters.map((raster) => raster.rx)), length / MAX_SEGMENTS) : Infinity; }

  /** 編集する前のかたまり old の形を引き継ぐ。isOld：形が変わったので、新しいものができるまでの代わりにするか */
  inherit(old, isOld) {
    for (const mode of MODES) this.levels[mode] = old.levels[mode].map((level) => ({ ...level, isOld: isOld || level.isOld, meshes: [] }));
  }

  /** 2D 用か 3D 用の形を片づける */
  clear(mode) {
    this.levels[mode].forEach(discard);
    this.levels[mode] = [];
  }
}

function discard({ line, fill, meshes }) {
  meshes.forEach((mesh) => mesh.removeFromParent());
  line.dispose();
  fill?.dispose();
}

const numbers = new WeakMap();
let nextNumber = 0;
/** 地物ごとの番号 */
function numberOf(feature) {
  if (!numbers.has(feature)) numbers.set(feature, nextNumber++);
  return numbers.get(feature);
}

/** items（[{ feature, points, x, y（範囲の真ん中） }…]）を、場所で4つずつに分けていく → [{ path（場所を表す文字）, items }]。分け方は、ほかの地物を編集しても変わらない */
function byPlace(items, [x, y, half] = [0, 0, 2 ** 26], path = '') {
  const total = items.reduce((sum, { points }) => sum + points, 0);
  if (total <= PIECE_POINTS || items.length < 2 || path.length >= DEEPEST) return [{ path, items }];
  const size = half / 2, quarters = Object.groupBy(items, (item) => (item.x < x ? 0 : 1) + (item.y < y ? 0 : 2));
  return Object.entries(quarters).flatMap(([k, inside]) => byPlace(inside, [x + (k % 2 ? size : -size), y + (k > 1 ? size : -size), size], path + k));
}

/**
 * 地物の組 groups = [{ part（vector-painter.js の部）, look（線の材質の名前）, features }] を、かたまりに分ける → { pieces, isLarge（頂点が多く、裏側で作るか）, width・height（全体の広さ m） }
 * before：編集する前のかたまりの一覧。その形は、新しいものが引き継ぐか、片づける
 */
export function split(groups, geometry, origin, before = []) {
  const counted = groups.map((group) => ({ ...group, items: group.features.map((feature) => ({ feature, points: pointCount(geometry, feature.shape) })).filter(({ points }) => points) }));          // 頂点が1つもない図形は、描かない
  const isLarge = counted.reduce((sum, { items }) => items.reduce((all, { points }) => all + points, sum), 0) > LARGE, known = new Map(before.map((piece) => [piece.key, piece]));
  const pieces = counted.flatMap(({ part, look, items }) => {
    if (!items.length) return [];
    const placed = isLarge ? items.map((item) => { const [west, south, east, north] = item.feature.box ?? growBox(item.feature.shape.flat(geometry === 'line' ? 1 : 2)); return { ...item, x: (west + east) / 2, y: (south + north) / 2 }; }) : items;
    const isWide = ({ points }) => isLarge && points > PIECE_POINTS / 2, { wide = [], rest = [] } = Object.groupBy(placed, (item) => (isWide(item) ? 'wide' : 'rest'));         // 頂点の多い地物は、それだけで1つにする
    const lots = [...wide.map((item) => ({ path: `単独${numberOf(item.feature)}`, items: [item] })), ...(rest.length ? isLarge ? byPlace(rest) : [{ path: '', items: rest }] : [])];
    return lots.map(({ path, items: inside }) => {
      const key = `${part.value}/${look}/${path}`, old = known.get(key), piece = new Piece({ key, part, look, features: inside.map(({ feature }) => feature) }, geometry, origin);
      if (old) piece.inherit(old, !piece.isSame(old));
      known.delete(key);
      return piece;
    });
  });
  known.forEach((piece) => MODES.forEach((mode) => piece.clear(mode)));
  const spread = (from, to) => (pieces.length ? Math.max(...pieces.map(({ box }) => box[to])) - Math.min(...pieces.map(({ box }) => box[from])) : 0);
  return { pieces, isLarge, width: spread(0, 2), height: spread(1, 3) };
}
