/**
 * 図形の重ね合わせ：面の中の切り抜き・残り・バッファー・1つに融合する。クリップなどのツールが、裏側（overlay-worker.js）で使う。
 *  面は Clipper2（lib/clipper2.js）で計算する。計算の間だけ座標を 0.1 mm の升目にそろえ、切ったあとに残る、もとの頂点は、元の値に戻す。
 *  2つの面の境が 1 mm 以内で重なっている所は、計算の前に、ぴったりそろえる（Figure の fit。細いすき間や切れ端を残さないため）。
 *  線と点は、位置の関係（relations.js）を使って、升目にそろえずに切り分ける。
 *  座標は平面直角座標 m。図形の持ち方は io/shapefile.js と同じ。
 */
import { Clipper64, ClipperOffset, ClipType, EndType, FillRule, JoinType, PathType, PolyTree64, rectClip } from '../../lib/clipper2.js';
import { growBox, insideTester, mapPoints, signedArea } from '../core/geometry.js';
import { Problem } from '../core/problem.js';
import { TOUCH } from '../core/topology.js';
import { covers, footOn, OUTSIDE, partsOf, placeOf } from './relations.js';

const PER_METER = 1e4;                 // 1 m を、升目いくつにするか
const FINE = 1e-3;                     // これより細かい違いは、計算の端数とみなす m（面の境をそろえる距離、残さない面と穴の平均の幅）
const FEW = 200;                       // 頂点がこれより多い面は、使う範囲だけに切り分けてから計算する
const AROUND = PER_METER;              // 切り分けるときに、まわりに付ける余裕（1 m）
const GROUP = 8;                       // 1つに融合するとき、いくつずつまとめていくか
const NOTHING = () => {};

const toGrid = (value) => Math.round(value * PER_METER);
/** 円や角の丸みを、直線の集まりで表すときの、ずれの限度 m：2 mm か、半径の 1/5000 の大きいほう（円の1周が、157 本まで。円の面積の違いは 0.05 % ほど）。ごく小さい円は、半径の 1/500 */
const roundness = (radius) => Math.min(Math.max(2e-3, radius / 5000), radius / 500);

/** 1つの地物の、計算に使う図形 */
export class Figure {
  #parts = null;
  #corners = null;
  #moved = new Map();                  // 相手の頂点にそろえた頂点（番号 → { at, own }）
  #added = new Map();                  // 辺の途中に加える、相手の頂点（辺の始まりの頂点の番号 → [{ along：辺の始まりから 0〜1, of：相手の図形, index：その頂点の番号 }…]）
  #paths = null;
  #tiles = new Map();

  /** shape：計算に使う座標、own：書き出す座標（同じ並び。なければ、shape から変換して作る）、index：地物の番号 */
  constructor(geometry, shape, own, index) {
    Object.assign(this, { geometry, shape, own, index, box: growBox(shape.flat(geometry === 'point' ? 0 : geometry === 'line' ? 1 : 2)) });
  }

  /** ひとつながりのものの一覧（relations.js） */
  get parts() { return this.#parts ??= partsOf(this.geometry, this.shape); }

  /** 面の頂点の index 番目 → { at：計算に使う座標, own：書き出す座標 }。番号は、面・輪・点の順の通し（辺の番号と同じ。辺は、その番号の頂点から始まる） */
  corner(index) {
    this.#corners ??= this.shape.flatMap((rings, p) => rings.flatMap((ring, r) => ring.slice(1).map((_, i) => ({ at: ring[i], own: this.own?.[p][r][i] }))));
    return this.#moved.get(index) ?? this.#corners[index];
  }

  /** 相手の面 other の境が、FINE 以内で重なっている所を、ぴったりそろえる：近い頂点は、相手をこちらに合わせ、辺に触れている頂点は、その辺の途中に加え合う。paths・near を使う前に、すませておく */
  fit(other) {
    const isSame = (s, i, t, j) => Math.hypot(s[i] - t[j], s[i + 1] - t[j + 1]) <= FINE;
    const add = (figure, edge, along, of, index) => { if (!figure.#added.has(edge)) figure.#added.set(edge, []); figure.#added.get(edge).push({ along, of, index }); };
    let first = 0;                                   // first・start：それぞれのひとつながりの面の、初めの頂点の番号
    for (const part of this.parts) {
      let start = 0;
      for (const against of other.parts) {
        const s = part.edges, t = against.edges, from = first, to = start;
        part.pairs(against, FINE, (i, j) => {
          const [a, b] = [from + i / 4, to + j / 4], own = footOn(s, i, t[j], t[j + 1]), back = footOn(t, j, s[i], s[i + 1]);
          if (isSame(s, i, t, j)) { if (!other.#moved.has(b)) other.#moved.set(b, this.corner(a)); return; }
          if (own.gap <= FINE ** 2 && !isSame(s, i + 2, t, j)) add(this, a, own.along, other, b);
          if (back.gap <= FINE ** 2 && !isSame(t, j + 2, s, i)) add(other, b, back.along, this, a);
        });
        start += t.length / 4;
      }
      first += part.edges.length / 4;
    }
  }

  /** 面を、Clipper2 の輪の一覧にする。外周は正の向き、穴は逆の向き。known：頂点の控え（corner の一覧）。その番号（1から）を、点の z に持たせる */
  paths(known) {
    const put = (corner) => ({ x: toGrid(corner.at[0]), y: toGrid(corner.at[1]), z: known.push(corner) });
    let index = 0;
    return this.#paths ??= this.shape.flatMap((rings) => rings.map((ring, r) => {
      const path = [];
      for (let i = 1; i < ring.length; i++, index++) path.push(put(this.corner(index)), ...(this.#added.get(index) ?? []).sort((a, b) => a.along - b.along).map(({ of, index: own }) => put(of.corner(own))));
      return (signedArea(ring) > 0) === !r ? path : path.reverse();
    }));
  }

  /** 範囲 [西, 南, 東, 北] のまわりだけの輪の一覧。頂点の多い面は、倍々の大きさの区画に切り分けて取っておく（大きな1つの面と、たくさんの小さな面でも速いように） */
  near([west, south, east, north], known) {
    const box = [toGrid(west) - AROUND, toGrid(south) - AROUND, toGrid(east) + AROUND, toGrid(north) + AROUND], paths = this.paths(known);
    const levelOf = (size) => Math.ceil(Math.log2(size)), highest = levelOf(Math.max(toGrid(this.box[2]) - toGrid(this.box[0]), toGrid(this.box[3]) - toGrid(this.box[1]), 1)) + 1;
    /** 大きさ 2^level の升の、i・j 番目から2つ分ずつの区画（どこにある範囲も、その大きさまでなら、どれか1つの区画に入る） */
    const tile = (level, i, j) => {
      const key = `${level}/${i}/${j}`;
      if (level >= highest) return paths;
      if (!this.#tiles.has(key)) {
        const wider = tile(level + 1, i >> 1, j >> 1), size = 2 ** level;
        this.#tiles.set(key, countOf(wider) <= FEW ? wider : rectClip({ left: i * size, top: j * size, right: (i + 2) * size, bottom: (j + 2) * size }, wider));
      }
      return this.#tiles.get(key);
    };
    if (countOf(paths) <= FEW) return paths;
    const level = levelOf(Math.max(box[2] - box[0], box[3] - box[1])), size = 2 ** level;
    return tile(level, Math.floor(box[0] / size), Math.floor(box[1] / size));
  }
}
const countOf = (paths) => paths.reduce((sum, path) => sum + path.length, 0);

export class Overlay {
  dropped = 0;                         // 小さすぎて省いた面の数
  #known = [];                         // もとの頂点の控え（Figure の paths）
  #toOwn;
  #least;

  /** toOwn(点)：計算に使う座標 → 書き出す座標、least：切ってできた面のうち、これより小さいものは省く ㎡ */
  constructor(toOwn = (point) => point, least = 0) {
    this.#toOwn = toOwn;
    this.#least = least * PER_METER ** 2;
  }

  /** 図形 figure の、面 others（figure に触れているもの。いくつでも）の中にある所 → 図形（なければ null）。点と線は、縁の上も含む */
  inside(figure, others) {
    if (!others.length) return null;
    const { geometry, shape, box, parts } = figure, areas = others.flatMap((other) => other.parts);
    if (geometry === 'polygon') return covers(areas, parts) ? this.#whole(figure) : this.#combine(ClipType.Intersection, figure, others, common(box, others.reduce((all, other) => growBox([[other.box[0], other.box[1]], [other.box[2], other.box[3]]], all), undefined)));
    const own = this.#whole(figure), found = geometry === 'point' ? own.filter((_, i) => placeOf(areas, ...shape[i]) !== OUTSIDE) : shape.flatMap((line, i) => this.#cutLine(line, own[i], parts[i], areas));
    return found.length ? found : null;
  }

  /** 面 figure から、面 others（figure に触れているもの。いくつでも）を除いた残り → 図形（なければ null） */
  outside(figure, others) {
    if (!others.length) return this.#whole(figure);
    return covers(others.flatMap(({ parts }) => parts), figure.parts) ? null : this.#combine(ClipType.Difference, figure, others, figure.box);
  }

  /** 図形 a と b の、重なりの大きさ：面どうしは面積 ㎡、線と面は長さ m（触れているだけなら 0）、そのほかは、比べられないので null */
  amount(a, b) {
    if (a.geometry === 'polygon' && b.geometry === 'polygon') {
      const box = common(a.box, b.box);
      return box[0] < box[2] && box[1] < box[3] ? run(ClipType.Intersection, a.near(box, this.#known), b.near(box, this.#known)).map(sizeOf).reduce((sum, { area, width }) => (width < FINE * PER_METER ? sum : sum + area / 2), 0) / PER_METER ** 2 : 0;
    }
    const [line, area] = a.geometry === 'line' ? [a, b] : [b, a];
    if (line.geometry !== 'line' || area.geometry !== 'polygon') return null;
    return (this.inside(line, [area]) ?? []).reduce((sum, points) => sum + points.reduce((length, [x, y], i) => (i ? length + Math.hypot(x - points[i - 1][0], y - points[i - 1][1]) : 0), 0), 0);
  }

  /**
   * バッファー → 図形（なければ null）。distance：広げる幅 m（面は、負なら内側へ縮める）
   * isFlat：線の端を、丸めずに平らにするか、isBand：面の縁に沿った帯だけにするか（もとの面か、縮めた残りを除く）
   */
  buffer(figure, distance, options) {
    return this.#shapeOf(ClipType.Union, this.#spread(figure, distance, options));
  }

  /** いくつものバッファーを、1つに融合する → 図形の一覧（つながった所ごとに、1つの面）。items = [[figure, distance]…]（場所の近いものどうしが並んでいると速い）、report(文字, 0〜1)：進み具合を伝える */
  dissolve(items, options, report) {
    let groups = items.map(([figure, distance], i) => {
      report('バッファーを作っています', i / items.length * 0.4);
      return this.#spread(figure, distance, options);
    });
    for (let done = 0, all = groups.length / (GROUP - 1); groups.length > GROUP;) {
      groups = Array.from({ length: Math.ceil(groups.length / GROUP) }, (_, i) => {
        report('結果を融合しています', 0.4 + 0.6 * Math.min(1, done++ / all));
        return run(ClipType.Union, groups.slice(i * GROUP, (i + 1) * GROUP).flat());
      });
    }
    return (this.#shapeOf(ClipType.Union, groups.flat()) ?? []).map((polygon) => [polygon]);
  }

  /** 図形を、そのまま書き出す座標で返す */
  #whole({ geometry, shape, own }) {
    return own ?? mapPoints(geometry, shape, (point) => this.#toOwn(point));
  }

  /** 面 figure と、面 others を、type のとおりに組み合わせる → 図形（なければ null）。box：結果が入る範囲（このまわりだけを計算する） */
  #combine(type, figure, others, box) {
    return this.#shapeOf(type, figure.near(box, this.#known), others.flatMap((other) => other.near(common(other.box, box), this.#known)));
  }

  /** 広げた（縮めた）輪の一覧 */
  #spread(figure, distance, { isFlat, isBand }) {
    const { geometry, shape } = figure, isArea = geometry === 'polygon', offset = new ClipperOffset(2, roundness(Math.abs(distance)) * PER_METER), delta = Math.round(distance * PER_METER);
    if (isArea) {
      const own = run(ClipType.Union, figure.paths(this.#known)), made = [];          // 部分どうしの重なりや、輪のねじれを、先にほどいておく
      if (!delta) return isBand ? [] : own;
      offset.addPaths(own, JoinType.Round, EndType.Polygon);
      offset.execute(delta, made);
      return !isBand ? made : delta > 0 ? run(ClipType.Difference, made, own) : run(ClipType.Difference, own, made);
    }
    const made = [];
    for (const line of geometry === 'point' ? shape.map((point) => [point]) : shape) {
      const path = line.map(([x, y]) => ({ x: toGrid(x), y: toGrid(y) })), [first, last] = [path[0], path.at(-1)], isLoop = path.length > 3 && first.x === last.x && first.y === last.y;
      offset.addPaths([isLoop ? path.slice(1) : path], JoinType.Round, isLoop ? EndType.Joined : isFlat && path.some(({ x, y }) => x !== first.x || y !== first.y) ? EndType.Butt : EndType.Round);
    }
    if (delta > 0) offset.execute(delta, made);
    return made;
  }

  /** 輪の一覧 subject と clip を、type のとおりに組み合わせて、図形にする（面が残らなければ null）。升目の値を、書き出す座標に戻す */
  #shapeOf(type, subject, clip) {
    const tree = new PolyTree64(), polygons = [];
    const back = ({ x, y, z }) => {
      const found = this.#known[z - 1];
      return found && toGrid(found.at[0]) === x && toGrid(found.at[1]) === y ? found.own ?? this.#toOwn(found.at) : this.#toOwn([x / PER_METER, y / PER_METER]);
    };
    const ringOf = (path) => { const ring = path.map(back); return [...ring, ring[0]]; };
    run(type, subject, clip, tree);
    const waiting = childrenOf(tree);                // 外周の一覧（穴の中の島も、別の面として加えていく）
    while (waiting.length) {
      const outer = waiting.pop(), holes = childrenOf(outer);
      for (const { area, rings } of polygonsOf([outer, ...holes].map(({ poly }) => poly))) if (area >= this.#least) polygons.push(rings.map(ringOf)); else this.dropped++;
      for (const hole of holes) waiting.push(...childrenOf(hole));
    }
    return polygons.length ? polygons : null;
  }

  /** 折れ線 line（own：書き出す座標、part：relations.js の形）の、面 areas の中（縁の上も）にある所 → 折れ線の一覧 */
  #cutLine(line, own, part, areas) {
    const pieces = [];
    let open = null, last = null;                    // open：いま伸ばしている線、last：前の区間が、面の中か外か（縁の近くで、決め直すときは null）
    for (let i = 0; i + 1 < line.length; i++) {
      const [ax, ay] = line[i], [bx, by] = line[i + 1], length = Math.hypot(bx - ax, by - ay), { cuts, isFree } = part.cutsOn(i * 4, areas);
      const at = (cut) => (cut * length <= 2 * TOUCH ? own[i] : (1 - cut) * length <= 2 * TOUCH ? own[i + 1] : this.#toOwn([ax + (bx - ax) * cut, ay + (by - ay) * cut]));
      const add = (point) => { if (open.at(-1) !== point) open.push(point); };
      for (let c = 1; c < cuts.length; c++) {
        const [from, to] = [cuts[c - 1], cuts[c]];
        if ((to - from) * length > 2 * TOUCH) {
          const middle = (from + to) / 2;
          if (!isFree || last === null) last = placeOf(areas, ax + (bx - ax) * middle, ay + (by - ay) * middle) !== OUTSIDE;
          if (last && !open) pieces.push(open = [at(from)]);
          if (!last && open) { add(at(from)); open = null; }
        }
        if (open && to === 1) add(own[i + 1]);
      }
      if (!isFree) last = null;
    }
    const [first, end] = [line[0], line.at(-1)];
    if (pieces.length > 1 && first[0] === end[0] && first[1] === end[1] && pieces[0][0] === own[0] && pieces.at(-1).at(-1) === own.at(-1)) pieces[0] = [...pieces.pop(), ...pieces[0].slice(1)];         // 輪になった線の、始点をまたぐ所は、つなぐ
    return pieces;
  }
}

/** Clipper2 の計算を1つ行う → 輪の一覧（tree を渡すと、外周と穴の親子の形で、そこに入れる） */
function run(type, subject, clip = [], tree = null) {
  const clipper = new Clipper64(), made = [];
  clipper.zCallback = NOTHING;                       // これを入れておくと、もとの頂点の番号（z）が、結果まで運ばれる
  clipper.addPaths(subject, PathType.Subject);
  clipper.addPaths(clip, PathType.Clip);
  if (!clipper.execute(type, FillRule.NonZero, tree ?? made)) throw new Problem('図形の計算ができませんでした。');
  return made;
}

const childrenOf = (node) => Array.from({ length: node.count }, (_, i) => node.child(i));
/** 2つの範囲の、重なる所 */
const common = (a, b) => [Math.max(a[0], b[0]), Math.max(a[1], b[1]), Math.min(a[2], b[2]), Math.min(a[3], b[3])];

/** 1つの外周とその穴 → 面の一覧 [{ rings：[外周, 穴…], area }]。外周と穴、穴どうしが、同じ点で触れ合っているときは、そこで分ける。細すぎるものは除く */
function polygonsOf(paths) {
  const rings = untangle(paths).map((path) => ({ path, ...sizeOf(path) })).filter(({ width }) => width >= FINE * PER_METER);
  const made = rings.filter(({ area }) => area > 0).sort((a, b) => a.area - b.area).map(({ path, area }) => ({ rings: [path], area: area / 2, holds: null }));
  for (const { path, area } of made.length ? rings.filter((ring) => ring.area < 0) : []) {
    const [a, b] = path, outer = made.length > 1 && made.find((each) => (each.holds ??= insideTester(each.rings[0].map(({ x, y }) => [x, y])))([(a.x + b.x) / 2, (a.y + b.y) / 2])) || made[0];          // 外周がいくつもあれば、穴を囲むもののうち、一番小さいもの
    outer.rings.push(path);
    outer.area += area / 2;
  }
  return made;
}

/** 輪の集まり（内側は、進む向きの左）を、同じ点を2度通らない輪に分ける。点で触れ合う所では、いつも一番左へ曲がる */
function untangle(rings) {
  const keyOf = ({ x, y }) => `${x}/${y}`, nexts = new Map();          // 点 → { point, to：その点から出る辺の、行き先の一覧 }
  let count = 0;
  for (const ring of rings) {
    ring.forEach((point, i) => { const key = keyOf(point); if (!nexts.has(key)) nexts.set(key, { point, to: [] }); nexts.get(key).to.push(keyOf(ring[(i + 1) % ring.length])); });
    count += ring.length;
  }
  if (nexts.size === count) return rings;
  const made = [], toward = (from, to) => Math.atan2(to.y - from.y, to.x - from.x), turnOf = (angle) => (angle <= 0 ? angle + 2 * Math.PI : angle);
  for (const [start, { to: waiting }] of nexts) {
    while (waiting.length) {
      const trail = [start], places = new Map([[start, 0]]);
      for (let key = waiting.pop(); trail.length;) {
        const before = nexts.get(trail.at(-1)).point, { point, to } = nexts.get(key);
        if (places.has(key)) {
          const loop = trail.splice(places.get(key));
          loop.forEach((passed) => places.delete(passed));
          made.push(loop.map((passed) => nexts.get(passed).point));
          if (!trail.length) break;
        }
        places.set(key, trail.length);
        trail.push(key);
        const back = toward(point, before), turns = to.map((next) => turnOf(back - toward(point, nexts.get(next).point)));
        [key] = to.splice(turns.indexOf(Math.min(...turns)), 1);
      }
    }
  }
  return made;
}

/** 輪の、向き付きの面積（× 2）と、平均の幅（面積 × 2 ÷ 周囲長） */
function sizeOf(path) {
  let area = 0, around = 0;
  const [{ x: x0, y: y0 }] = path;
  for (let i = 0, before = path.at(-1); i < path.length; before = path[i++]) {
    const { x, y } = path[i];
    area += (before.x - x0) * (y - y0) - (x - x0) * (before.y - y0);
    around += Math.hypot(x - before.x, y - before.y);
  }
  return { area, width: Math.abs(area) / (around || 1) };
}
