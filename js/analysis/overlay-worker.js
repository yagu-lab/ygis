/**
 * 図形を重ねる計算をする Web Worker：クリップ・インターセクト・ユニオン・バッファー・空間結合（js/processing/overlay-job.js から頼む）。
 *  受け取る：{ task（下の TASKS の名前）, inputs：入力の一覧 [{ 図形（core/pack.js の形）, epsg（その座標系） }], epsg：計算に使う平面直角座標系, out：書き出す座標系, ほかは仕事ごとの設定 }
 *  返す　　：{ shapes：できた図形（core/pack.js の形。空間結合ではなし）, a・b：それぞれのもとになった、1つ目・2つ目の入力の番号（なければ -1）, ほかは仕事ごとの結果 }
 */
import '../../lib/proj4.js';
import { serve } from '../core/background.js';
import { isSameFrame, transformer } from '../core/crs.js';
import { mapPoints, soundShape } from '../core/geometry.js';
import { buffersOf, pack, unpack } from '../core/pack.js';
import { TOUCH } from '../core/topology.js';
import { Figure, Overlay } from './overlay.js';
import { Finder, gapBetween, isNear, RELATIONS } from './relations.js';

const REPORT_MS = 100;                 // 進み具合を伝える間隔

serve(({ task, inputs, epsg, out, ...order }, tools) => {
  let told = 0;
  const report = (text, ratio) => { if (performance.now() - told > REPORT_MS) { told = performance.now(); tools.report(text, ratio); } };
  const { made = [], ...result } = TASKS[task](inputs.map((input) => figuresOf(input, epsg, out)), { ...order, toOwn: transformer(epsg, out), report });
  const shapes = pack(order.geometry ?? inputs[0].geometry, made.map(({ shape }) => shape)), a = Int32Array.from(made, (each) => each.a ?? -1), b = Int32Array.from(made, (each) => each.b ?? -1);
  return { value: { shapes, a, b, ...result }, transfer: [...buffersOf(shapes), a.buffer, b.buffer] };
});

/** 入力の図形 → Figure の一覧（図形のないものと、点の足りない線・輪は除く） */
function figuresOf({ epsg: from, ...packed }, epsg, out) {
  const { geometry } = packed, convert = transformer(from, epsg), isMoved = !isSameFrame(from, epsg);
  return unpack(packed).flatMap((given, index) => {
    const shape = given && soundShape(geometry, given);
    return shape ? [new Figure(geometry, isMoved ? mapPoints(geometry, shape, convert) : shape, isSameFrame(from, out) ? shape : null, index)] : [];
  });
}

/** figures のそれぞれに、触れている others の一覧を付ける → [{ figure, met }] */
function pairsOf(figures, others, report) {
  const finder = new Finder(others);
  return figures.map((figure, i) => {
    const met = [];
    report('重なりを調べています', i / figures.length * 0.3);
    finder.some(figure.box, TOUCH, (other) => { if (isNear(figure.parts, other.parts)) met.push(other); });
    return { figure, met: met.sort((p, q) => p.index - q.index) };
  });
}

/** 触れ合っている面どうしの境を、ぴったりそろえる。pairs のあとに、同じ入力の中の、となり合う面（groups のそれぞれ）もそろえる */
function fitAll(pairs, groups, report) {
  for (const { figure, met } of pairs) for (const other of met) figure.fit(other);
  for (const figures of groups) {
    const finder = new Finder(figures);
    figures.forEach((figure, i) => {
      report('境をそろえています', 0.3 + i / figures.length * 0.1);
      finder.some(figure.box, TOUCH, (other) => { if (other.index > figure.index) figure.fit(other); });
    });
  }
}

const TASKS = {
  /** 1つ目の入力の、2つ目の面の内側にある所だけを残す */
  clip([figures, masks], { toOwn, report }) {
    const pairs = pairsOf(figures, masks, report), overlay = new Overlay(toOwn);
    if (figures[0]?.geometry === 'polygon') fitAll(pairs, [masks], report);
    return { made: pairs.flatMap(({ figure, met }, i) => {
      report('切り抜いています', 0.4 + i / pairs.length * 0.6);
      const shape = overlay.inside(figure, met);
      return shape ? [{ shape, a: figure.index }] : [];
    }) };
  },

  /** 1つ目の入力と、2つ目の面の、重なる組ごとに、重なった所。isUnion：1つ目の残りと、2つ目の残りも加えるか（どちらも面のとき）、least：これより小さい面は省く ㎡ */
  overlap([figures, areas], { isUnion, least, toOwn, report }) {
    const pairs = pairsOf(figures, areas, report), overlay = new Overlay(toOwn, least), made = [];
    const add = (shape, a, b) => { if (shape) made.push({ shape, a, b }); };
    if (figures[0]?.geometry === 'polygon') fitAll(pairs, isUnion ? [figures, areas] : [], report);
    pairs.forEach(({ figure, met }, i) => {
      report('重ねています', 0.4 + i / pairs.length * (isUnion ? 0.4 : 0.6));
      for (const other of met) add(overlay.inside(figure, [other]), figure.index, other.index);
      if (isUnion) add(overlay.outside(figure, met), figure.index);
    });
    if (isUnion) {
      const back = Map.groupBy(pairs.flatMap(({ figure, met }) => met.map((other) => ({ figure, other }))), ({ other }) => other);
      areas.forEach((area, i) => {
        report('残りを集めています', 0.8 + i / areas.length * 0.2);
        add(overlay.outside(area, (back.get(area) ?? []).map(({ figure }) => figure)), undefined, area.index);
      });
    }
    return { made, dropped: overlay.dropped };
  },

  /** まわりに広げた（内側へ縮めた）面。distances：地物ごとの幅 m（0 なら作らない。負なら内側へ）、isMerged：重なり合うものを1つに融合するか、isFlat・isBand：overlay.js の buffer */
  buffer([figures], { distances, isMerged, isFlat, isBand, toOwn, report }) {
    const wanted = figures.filter(({ index }) => distances[index]), overlay = new Overlay(toOwn), options = { isFlat, isBand };
    if (isMerged) return { made: wanted.length ? overlay.dissolve(new Finder(wanted).list.map((figure) => [figure, distances[figure.index]]), options, report).map((shape) => ({ shape })) : [] };
    return { made: wanted.flatMap((figure, i) => {
      report('バッファーを作っています', i / wanted.length);
      const shape = overlay.buffer(figure, distances[figure.index], options);
      return shape ? [{ shape, a: figure.index }] : [];
    }) };
  },

  /**
   * 1つ目の入力の地物ごとに、2つ目の入力から、位置の関係に合うものを探す → 組の a・b と、gaps（relation が 'nearest' のときの、間の距離 m）
   * relation：relations.js の RELATIONS の名前か 'nearest'（reach m 以内で、一番近いもの）、isAll：合うものすべてか（false なら、重なりが一番大きい1件。触れているだけのものは除く）、twins：1つ目の入力の番号 → 2つ目の入力の中の、同じ地物の番号（これとは結び付けない）
   */
  relate([figures, others], { relation, reach, isAll, twins, report }) {
    const finder = new Finder(others), overlay = new Overlay(), a = [], b = [], gaps = [], add = (figure, other, gap = 0) => { a.push(figure.index); b.push(other.index); gaps.push(gap); };
    figures.forEach((figure, i) => {
      report('位置を比べています', i / figures.length);
      const isOther = ({ index }) => twins?.[figure.index] !== index;
      if (relation === 'nearest') {
        const gapTo = (other, limit) => (isOther(other) ? gapBetween(figure.parts, other.parts, limit) : limit), found = finder.nearest(figure.box, reach + TOUCH, gapTo);
        if (!found) return;
        let { feature: first, gap } = found;
        finder.some(figure.box, found.gap, (other) => {          // 同じ距離のものがいくつもあれば、並びが先のもの
          const limit = found.gap + TOUCH, own = other.index < first.index ? gapTo(other, limit) : limit;
          if (own < limit) [first, gap] = [other, own];
        });
        add(figure, first, gap);
        return;
      }
      const met = [], { test } = RELATIONS[relation];
      finder.some(figure.box, TOUCH, (other) => { if (isOther(other) && test(figure.parts, other.parts)) met.push(other); });
      met.sort((p, q) => p.index - q.index);
      if (isAll) { for (const other of met) add(figure, other); return; }
      let best = null, most = 0;
      for (const other of met) {
        const size = overlay.amount(figure, other) ?? Infinity;
        if (size > most) [best, most] = [other, size];
      }
      if (best) add(figure, best);
    });
    return { a: Int32Array.from(a), b: Int32Array.from(b), gaps: Float64Array.from(gaps) };
  },
};
