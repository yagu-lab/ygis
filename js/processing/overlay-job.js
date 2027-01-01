/** 図形を重ねるツール（クリップ・インターセクト・ユニオン・バッファー・空間結合）に共通の部品：裏側（analysis/overlay-worker.js）への頼み方と、2つのレイヤの属性の並べ方 */
import { ask, stage } from '../core/background.js';
import { isSameFrame, transformer } from '../core/crs.js';
import { num } from '../core/format.js';
import { mapPoints, soundShape } from '../core/geometry.js';
import { buffersOf, pack, unpack } from '../core/pack.js';
import { planOne, planPairs } from './overlay-plan.js';
import { crsProblem, heightNote, renamedNote, sideBySide } from './vectors.js';

const MOST_POINTS = 4e6;                         // 一度に計算できる、頂点の数（これより多いと、メモリが足りなくなる）

/** 属性の「面積」などが、もとの数字のまま残ることの説明（ⓘ に出す） */
export const OLD_NUMBERS = '「面積」「延長」などの属性は、切る前の数字のまま残ります。切ったあとの大きさは、属性テーブルのフィールド計算で、$水平面積 や $水平距離 を使って入れ直せます。';

const planOf = (sources, project, options) => (sources.length > 1 ? planPairs(sources, project, options) : planOne(sources[0], project));

/** 入力（'source' の値。1つか2つ）の、使えない理由（よければ空）。growth：できる図形の頂点が、入力の何倍になるか、options：overlay と同じ */
export function inputProblem(sources, project, { growth = 1, ...options } = {}) {
  const trouble = crsProblem(sources.map(({ layers: [layer] }) => layer), project);
  if (trouble) return trouble;
  const count = planOf(sources, project, options).most * growth;
  return count > MOST_POINTS ? `重なる所の頂点が多すぎて（およそ ${num(Math.round(count / 1e4))} 万）、一度に計算できません。地物を選んで、何回かに分けてください。` : '';
}
/** 重ねる2つの入力の、使えない理由（よければ空） */
export const pairProblem = (sources, project, options) => (sources[0].layers[0].data === sources[1].layers[0].data ? '同じデータどうしは、重ねられません。別のレイヤを選んでください。' : inputProblem(sources, project, options));

/**
 * 計算を頼む → { shapes：できた図形, a・b：それぞれのもとになった、1つ目・2つ目の入力の地物の番号（なければ -1）, gaps・dropped（overlay-worker.js の返すもの）, epsg：できた図形の座標系（1つ目の入力と同じ） }。並びは、もとの地物の順
 * task：仕事の名前、sources：入力（'source' の値）の一覧、order：仕事ごとの設定、options：{ isUnion, reach, twins }（overlay-plan.js の planPairs）
 */
export async function overlay(task, sources, order, { project, ...progress }, options = {}) {
  progress.onProgress('重なる所を探しています', 0);
  const { epsgs, out, plane, batches, rest } = planOf(sources, project, options), { twins } = options, layers = sources.map(({ layers: [layer] }) => layer);
  const shapeOf = (side, index) => sources[side].features[index].source, made = [];        // made：[{ shape, a, b, gap }…]
  let dropped = 0;
  for (const [k, picks] of batches.entries()) {
    const own = stage(progress, k / batches.length, (k + 1) / batches.length), inputs = picks.map((list, side) => ({ ...pack(layers[side].geometry, list.map((index) => shapeOf(side, index))), epsg: epsgs[side] }));
    const places = twins && new Map(picks[1].map((index, i) => [index, i]));
    const found = await ask(new Worker(new URL('../analysis/overlay-worker.js', import.meta.url), { type: 'module' }), { task, inputs, epsg: plane, out, ...order, twins: twins && picks[0].map((index) => places.get(twins[index])) }, own, { transfer: inputs.flatMap(buffersOf) });
    const shapes = unpack(found.shapes), idOf = (side, i) => (i < 0 ? -1 : picks[side][i]);
    found.a.forEach((i, at) => made.push({ shape: shapes[at], a: idOf(0, i), b: idOf(1, found.b[at]), gap: found.gaps?.[at] }));
    dropped += found.dropped ?? 0;
  }
  rest.forEach((list, side) => {                                 // 重ならないものは、そのまま残す
    const { geometry } = layers[side], convert = transformer(epsgs[side], out);
    for (const index of list) {
      const shape = soundShape(geometry, shapeOf(side, index));
      if (shape) made.push({ shape: isSameFrame(epsgs[side], out) ? shape : mapPoints(geometry, shape, convert), a: side ? -1 : index, b: side ? index : -1 });
    }
  });
  const isFirst = ({ a }) => a >= 0;
  made.sort((p, q) => isFirst(q) - isFirst(p) || (isFirst(p) ? p.a - q.a : p.b - q.b));
  return { shapes: made.map(({ shape }) => shape), a: made.map(({ a }) => a), b: made.map(({ b }) => b), gaps: made.map(({ gap }) => gap), dropped, epsg: out };
}

/** 入力の属性を横に並べた、フィールドの一覧 */
export const fieldsOf = (sources) => sideBySide(...sources.map(({ layers: [{ fields }] }) => fields));
/** できた図形ごとの、属性の値。a・b：もとになった、それぞれの入力の番号（なければ -1 で、空欄にする） */
export function rowsOf(sources, { a, b }) {
  const [blankA, blankB] = sources.map(({ layers: [{ fields }] }) => fields.map(() => null)), [first, second] = sources.map(({ features }) => features);
  return Array.from(a, (i, k) => [...(first[i]?.values ?? blankA), ...(second[b[k]]?.values ?? blankB)]);
}

/** 設定の下に出す説明：フィールドの名前が変わること、点ごとの高さがなくなること */
export function writtenNote(sources, format) {
  const [{ layers: [layer], features }] = sources, blanks = sources.slice(1).flatMap(({ layers: [{ fields }] }) => fields.map(() => null));
  return [format === 'shp' && renamedNote({ encoding: layer.data.encoding, fields: fieldsOf(sources), rows: features.map(({ values }) => [...values, ...blanks]) }), heightNote([layer])].filter(Boolean).join('\n');
}
