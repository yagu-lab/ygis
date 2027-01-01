/**
 * 図形どうしの位置の関係：近いか（重なる・触れる・一定の距離以内）・すっぽり含むか・どれだけ離れているか。空間検索と、重ね合わせ（overlay.js）で使う。
 *  座標は平面直角座標 m。図形の持ち方は io/shapefile.js と同じ（点は点の一覧、線は折れ線の一覧、面は輪の一覧の一覧）。
 *  TOUCH（0.1 mm）より近い所は、触れているとみなす（となり合う面の、座標の計算の端数で、結果が変わらないように）。
 *  頂点の多い線や面でも速いように、辺を、範囲の木（Boxes）にまとめて、関係のない所を飛ばしながら調べる。
 */
import { TOUCH } from '../core/topology.js';

const BRANCH = 8;                      // 木の1つの節に、いくつまとめるか

/** 2つの範囲（a の i 番目と b の j 番目）の間の距離 */
const gapOf = (a, i, b, j) => Math.hypot(Math.max(0, a[i] - b[j + 2], b[j] - a[i + 2]), Math.max(0, a[i + 1] - b[j + 3], b[j + 1] - a[i + 3]));
/** 2つの範囲が、reach 以内にあるか */
const areNear = (a, i, b, j, reach) => gapOf(a, i, b, j) <= reach;

/** 範囲の木：範囲 [西, 南, 東, 北]… の並びを、隣どうし BRANCH 個ずつ囲んでいく（並びの近いものほど、場所も近いとよい） */
class Boxes {
  /** boxes：範囲を続けて並べた表 */
  constructor(boxes) {
    this.levels = [boxes];               // 0 段目が、もとの範囲。上の段ほど大きくまとめたもの
    for (let below = boxes; below.length > 4;) {
      const count = Math.ceil(below.length / 4 / BRANCH), level = new Float64Array(count * 4);
      for (let i = 0; i < count; i++) {
        const box = [Infinity, Infinity, -Infinity, -Infinity];
        for (let k = i * BRANCH * 4; k < Math.min(below.length, (i + 1) * BRANCH * 4); k += 4) {
          box[0] = Math.min(box[0], below[k]);
          box[1] = Math.min(box[1], below[k + 1]);
          box[2] = Math.max(box[2], below[k + 2]);
          box[3] = Math.max(box[3], below[k + 3]);
        }
        level.set(box, i * 4);
      }
      this.levels.push(level);
      below = level;
    }
  }

  get top() { return this.levels.length - 1; }
  /** level 段目の i 番目の、1つ下の段での番号 [始まり, 終わり（含まない）] */
  inside(level, i) { return [i * BRANCH, Math.min(this.levels[level - 1].length / 4, (i + 1) * BRANCH)]; }

  /** 範囲 box の reach 以内にあるものを、visit(番号) に渡す。visit が true を返したら、そこでやめる → やめたか */
  search(box, reach, visit, level = this.top, i = 0) {
    if (!areNear(this.levels[level], i * 4, box, 0, reach)) return false;
    if (!level) return visit(i) === true;
    const [from, to] = this.inside(level, i);
    for (let k = from; k < to; k++) if (this.search(box, reach, visit, level - 1, k)) return true;
    return false;
  }

  /** 範囲 box に近いものから順に、measure(番号, ここまでの一番近い距離) で距離を測る → 一番近い距離（reach 以内になければ reach） */
  nearest(box, reach, measure, level = this.top, i = 0) {
    if (!level) return Math.min(reach, measure(i, reach));
    const [from, to] = this.inside(level, i), below = this.levels[level - 1], inside = [];
    for (let k = from; k < to; k++) inside.push([gapOf(below, k * 4, box, 0), k]);
    inside.sort(([p], [q]) => p - q);
    for (const [gap, k] of inside) if (gap < reach) reach = this.nearest(box, reach, measure, level - 1, k);
    return reach;
  }
}

const boxAt = (table, k) => [Math.min(table[k], table[k + 2]), Math.min(table[k + 1], table[k + 3]), Math.max(table[k], table[k + 2]), Math.max(table[k + 1], table[k + 3])];

/** 点 (x, y) から線分 t の k 番目までの距離の2乗と、一番近い所の位置（線分の始まりから 0〜1） */
export function footOn(t, k, x, y) {
  const dx = t[k + 2] - t[k], dy = t[k + 3] - t[k + 1], along = Math.min(1, Math.max(0, ((x - t[k]) * dx + (y - t[k + 1]) * dy) / (dx * dx + dy * dy || 1)));
  return { gap: (x - t[k] - dx * along) ** 2 + (y - t[k + 1] - dy * along) ** 2, along };
}

/** 線分 s の i 番目と、t の j 番目が、途中で交わる所（s の始まりから 0〜1。交わらなければ -1） */
function crossing(s, i, t, j) {
  const side = (table, k, x, y) => (table[k + 2] - table[k]) * (y - table[k + 1]) - (table[k + 3] - table[k + 1]) * (x - table[k]);
  const p = side(t, j, s[i], s[i + 1]), q = side(t, j, s[i + 2], s[i + 3]);
  return p * q < 0 && side(s, i, t[j], t[j + 1]) * side(s, i, t[j + 2], t[j + 3]) < 0 ? p / (p - q) : -1;
}

/** ひとつながりの図形（1点・1本の折れ線・1つの面とその穴）の、辺の集まり。点は、長さ 0 の辺とみなす */
class Part {
  constructor(lines, isArea) {
    const count = lines.reduce((sum, line) => sum + Math.max(1, line.length - 1), 0), edges = new Float64Array(count * 4), boxes = new Float64Array(count * 4);
    let at = 0;
    for (const line of lines) {
      for (let i = 0; i < Math.max(1, line.length - 1); i++, at += 4) {
        const [ax, ay] = line[i], [bx, by] = line[i + 1] ?? line[i];
        edges[at] = ax; edges[at + 1] = ay; edges[at + 2] = bx; edges[at + 3] = by;
        boxes.set(boxAt(edges, at), at);
      }
    }
    Object.assign(this, { edges, isArea, tree: new Boxes(boxes) });
    this.box = this.tree.levels.at(-1);
  }

  /** ほかのものの辺と、囲む範囲が reach 以内にある組を、visit(自分の辺の位置, 相手の辺の位置) に渡す。visit が true を返したら、そこでやめる → やめたか */
  pairs(other, reach, visit, a = this.tree.top, i = 0, b = other.tree.top, j = 0) {
    if (!areNear(this.tree.levels[a], i * 4, other.tree.levels[b], j * 4, reach)) return false;
    if (!a && !b) return visit(i * 4, j * 4) === true;
    const [from, to] = a >= b ? this.tree.inside(a, i) : other.tree.inside(b, j);
    for (let k = from; k < to; k++) if (a >= b ? this.pairs(other, reach, visit, a - 1, k, b, j) : this.pairs(other, reach, visit, a, i, b - 1, k)) return true;
    return false;
  }

  /** ほかのものの辺と、reach 以内にある所があるか */
  meets(other, reach) {
    const s = this.edges, t = other.edges, least = reach * reach;
    return this.pairs(other, reach, (p, q) => crossing(s, p, t, q) >= 0 || footOn(t, q, s[p], s[p + 1]).gap <= least || footOn(t, q, s[p + 2], s[p + 3]).gap <= least || footOn(s, p, t[q], t[q + 1]).gap <= least || footOn(s, p, t[q + 2], t[q + 3]).gap <= least);
  }

  /** 初めの点 */
  get start() { return this.edges.subarray(0, 2); }

  /** 点が、面の中にあるか（縁の上は、どちらになるか決まらない） */
  holds(x, y) {
    if (!this.isArea) return false;
    const { edges } = this;
    let inside = false;
    this.tree.search([x, y, Infinity, y], 0, (i) => {                    // 点から東へのばした線と交わる辺を数える
      const k = i * 4, ay = edges[k + 1], by = edges[k + 3];
      if ((ay > y) !== (by > y) && x < edges[k] + (y - ay) / (by - ay) * (edges[k + 2] - edges[k])) inside = !inside;
    });
    return inside;
  }

  /** ほかのものの辺との、一番近い所の距離（reach 以内になければ reach） */
  gapTo(other, reach) {
    return this.tree.nearest(other.box, reach, (i, best) => other.tree.nearest(boxAt(this.edges, i * 4), best, (j) => {
      const s = this.edges, t = other.edges, p = i * 4, q = j * 4;
      return crossing(s, p, t, q) >= 0 ? 0 : Math.sqrt(Math.min(footOn(t, q, s[p], s[p + 1]).gap, footOn(t, q, s[p + 2], s[p + 3]).gap, footOn(s, p, t[q], t[q + 1]).gap, footOn(s, p, t[q + 2], t[q + 3]).gap));
    }));
  }

  /** 辺の k 番目を、図形 parts の辺と交わる所・触れる所で区切る → { cuts：区切る位置（辺の始まりから 0〜1。小さい順で、両端も入る）, isFree：parts の辺が、近くにないか } */
  cutsOn(k, parts) {
    const { edges } = this, box = boxAt(edges, k), cuts = [0, 1];
    let isFree = true;
    for (const { edges: other, tree } of parts) {
      tree.search(box, TOUCH, (i) => {
        const j = i * 4, met = crossing(edges, k, other, j);
        isFree = false;
        if (met >= 0) cuts.push(met);
        for (const end of [j, j + 2]) { const { gap, along } = footOn(edges, k, other[end], other[end + 1]); if (gap <= TOUCH * TOUCH) cuts.push(along); }
      });
    }
    return { cuts: cuts.sort((p, q) => p - q), isFree };
  }

  /** 辺の k 番目を cutsOn で区切って、それぞれの真ん中の点を visit(x, y, 辺が近くにないか) に渡す。visit が false を返したら、そこでやめる → 最後まで調べたか */
  eachPiece(k, parts, visit) {
    const [ax, ay, bx, by] = this.edges.subarray(k, k + 4), length = Math.hypot(bx - ax, by - ay), { cuts, isFree } = this.cutsOn(k, parts);
    for (let c = 1; c < cuts.length; c++) {
      if (length && (cuts[c] - cuts[c - 1]) * length <= 2 * TOUCH) continue;
      const middle = (cuts[c] + cuts[c - 1]) / 2;
      if (!visit(ax + (bx - ax) * middle, ay + (by - ay) * middle, isFree)) return false;
      if (!length) break;
    }
    return true;
  }
}

/** 図形 → ひとつながりのものの一覧 */
export function partsOf(geometry, shape) {
  if (geometry === 'point') return shape.map((point) => new Part([[point]], false));
  return geometry === 'line' ? shape.map((line) => new Part([line], false)) : shape.map((rings) => new Part(rings, true));
}

/** 図形 a と b が、reach m 以内にあるか（重なる・触れるを含む） */
export const isNear = (a, b, reach = TOUCH) => a.some((p) => b.some((q) => areNear(p.box, 0, q.box, 0, reach) && (p.meets(q, reach) || p.holds(...q.start) || q.holds(...p.start))));        // 辺が離れていれば、片方がもう片方の中にすっぽり入っているかは、1点で決まる

/** 図形 a と b の、一番近い所の距離 m（重なっていれば 0、reach 以内になければ reach） */
export const gapBetween = (a, b, reach) => a.reduce((best, p) => b.reduce((near, q) => (near && gapOf(p.box, 0, q.box, 0) < near ? (p.holds(...q.start) || q.holds(...p.start) ? 0 : p.gapTo(q, near)) : near), best), reach);

const EDGE = 0, INSIDE = 1;
export const OUTSIDE = 2;
/** 点が、面 areas の縁の上・中・外の、どれか */
export function placeOf(areas, x, y) {
  const at = [x, y, x, y];
  if (areas.some(({ edges, tree }) => tree.search(at, TOUCH, (i) => footOn(edges, i * 4, x, y).gap <= TOUCH * TOUCH))) return EDGE;
  return areas.some((area) => area.holds(x, y)) ? INSIDE : OUTSIDE;
}

/** 面 areas が、図形 parts をすっぽり含むか（縁に触れていてもよい。縁の上だけにあるものは、含まない。QGIS の「含む」と同じ） */
export function covers(areas, parts) {
  let hasInside = false;
  for (const part of parts) {
    let last = EDGE;
    for (let k = 0; k < part.edges.length; k += 4) {
      const isFine = part.eachPiece(k, areas, (x, y, isFree) => {
        if (!isFree || last !== INSIDE) last = placeOf(areas, x, y);          // 近くに縁のない辺は、前の辺と同じ側にある
        if (last === INSIDE) hasInside = true;
        return last !== OUTSIDE;
      });
      if (!isFine) return false;
    }
  }
  if (!parts[0].isArea) return hasInside;
  // 面どうし：外周が中にあっても、含む側の穴や、離れた面の間が、含まれる側の中にあれば、含んでいない
  return areas.every((area) => parts.every((part) => !area.tree.search(part.box, TOUCH, (i) => {
    const k = i * 4, { edges } = area, nx = edges[k + 1] - edges[k + 3], ny = edges[k + 2] - edges[k], step = 3 * TOUCH / (Math.hypot(nx, ny) || 1);
    return !area.eachPiece(k, parts, (x, y) => placeOf(parts, x, y) !== INSIDE || [step, -step].every((side) => placeOf(areas, x + nx * side, y + ny * side) !== OUTSIDE));
  })));
}

/** 空間検索で選べる関係 → { label, needs（面でなければならない側。'target'：選ばれる側、'base'：基準の側）, test(選ばれる側, 基準, 距離 m) } */
export const RELATIONS = {
  meets: { label: '交差する', test: (target, base) => isNear(target, base) },
  within: { label: '中に含まれる', needs: 'base', test: (target, base) => covers(base, target) },
  contains: { label: '中に含む', needs: 'target', test: (target, base) => covers(target, base) },
  near: { label: '一定の距離以内', test: (target, base, reach) => isNear(target, base, reach + TOUCH) },
};

/** 地物を、場所の近いものどうしが並ぶようにそろえる（木でまとめたとき、囲む範囲が小さくなるように） */
function neighborly(features) {
  const middle = ({ box }, k) => box[k] + box[k + 2], columns = Math.ceil(Math.sqrt(features.length / BRANCH)), sorted = features.toSorted((p, q) => middle(p, 0) - middle(q, 0)), size = Math.ceil(features.length / columns);
  return Array.from({ length: columns }, (_, i) => sorted.slice(i * size, (i + 1) * size).sort((p, q) => middle(p, 1) - middle(q, 1))).flat();
}

/** 地物の一覧（どれも { box }）から、場所の近いものを探す */
export class Finder {
  constructor(features) {
    this.list = neighborly(features);
    this.tree = new Boxes(Float64Array.from(this.list.flatMap(({ box }) => box)));
  }

  /** 範囲 box の reach 以内にある地物を、test(地物) に渡す。test が true を返したら、そこでやめる → やめたか */
  some(box, reach, test) { return this.list.length > 0 && this.tree.search(box, reach, (i) => test(this.list[i])); }

  /** 範囲 box に近い地物から順に、measure(地物, ここまでの一番近い距離) で距離を測る → { feature：一番近い地物, gap } か、reach より近いものがなければ null */
  nearest(box, reach, measure) {
    let feature = null;
    const gap = this.list.length ? this.tree.nearest(box, reach, (i, best) => { const own = measure(this.list[i], best); if (own < best) feature = this.list[i]; return own; }) : reach;
    return feature && { feature, gap };
  }
}

/**
 * 基準の地物を決めて、関係を調べる関数を作る → (地物) → どれか1つでも、その関係にあるか。自分自身とは比べない
 * geometry・baseGeometry：選ばれる側と基準の側の図形の種類、base：基準の地物の一覧、relation：RELATIONS の名前、reach：'near' のときの距離 m
 */
export function relationTo(base, { geometry, baseGeometry, relation, reach = 0 }) {
  const finder = new Finder(base.filter(({ shape }) => shape)), made = new Map(), { test } = RELATIONS[relation], margin = relation === 'near' ? reach + TOUCH : TOUCH;
  const baseParts = (feature) => { if (!made.has(feature)) made.set(feature, partsOf(baseGeometry, feature.shape)); return made.get(feature); };
  return (feature) => {
    if (!feature.shape) return false;
    let own = null;
    return finder.some(feature.box, margin, (other) => other !== feature && test(own ??= partsOf(geometry, feature.shape), baseParts(other), reach));
  };
}
