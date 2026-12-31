/** 図形を重ねるツール（クリップ・インターセクト・ユニオン・バッファー・空間結合）に共通の部品：裏側（analysis/overlay-worker.js）への頼み方と、2つのレイヤの属性の並べ方 */
import { ask } from '../core/background.js';
import { isPlane, zoneFor } from '../core/crs.js';
import { num } from '../core/format.js';
import { buffersOf, pack, pointCount, unpack } from '../core/pack.js';
import { epsgOf } from './areas.js';
import { crsProblem, heightNote, shortenedNote, sideBySide } from './vectors.js';

const MOST_POINTS = 4e6;                         // 一度に計算できる、頂点の数（これより多いと、メモリが足りなくなる）

/** 属性の「面積」などが、もとの数字のまま残ることの説明（ⓘ に出す） */
export const OLD_NUMBERS = '「面積」「延長」などの属性は、切る前の数字のまま残ります。切ったあとの大きさは、属性テーブルのフィールド計算で、$水平面積 や $水平距離 を使って入れ直せます。';

/** 入力（'source' の値）の、使えない理由（よければ空）。growth：できる図形の頂点が、入力の何倍になるか */
export function inputProblem(sources, project, growth = 1) {
  const count = sources.reduce((sum, { layers: [{ geometry }], features }) => sum + features.reduce((all, { source }) => all + pointCount(geometry, source), 0), 0) * growth;
  return crsProblem(sources.map(({ layers: [layer] }) => layer), project) || (count > MOST_POINTS ? `頂点が多すぎて（およそ ${num(Math.round(count / 1e4))} 万）、一度に計算できません。地物を選んで、何回かに分けてください。` : '');
}
/** 重ねる2つの入力の、使えない理由（よければ空） */
export const pairProblem = (sources, project) => (sources[0].layers[0].data === sources[1].layers[0].data ? '同じデータどうしは、重ねられません。別のレイヤを選んでください。' : inputProblem(sources, project));

/**
 * 計算を頼む → { shapes, a, b, epsg（できた図形の座標系。1つ目の入力と同じ）, … }（overlay-worker.js の返すもの）
 * task：仕事の名前、sources：入力（'source' の値）の一覧、order：仕事ごとの設定
 */
export async function overlay(task, sources, order, { project, ...progress }) {
  const layers = sources.map(({ layers: [layer] }) => layer), known = layers.map(({ epsg }) => epsg).find(Boolean) ?? project.epsg, [out] = layers.map((layer) => epsgOf(layer, known));
  progress.onProgress('図形を集めています', 0);
  const inputs = sources.map(({ features }, i) => ({ ...pack(layers[i].geometry, features.map(({ source }) => source)), epsg: epsgOf(layers[i], known) }));
  const plane = [out, project.epsg].find(isPlane) ?? zoneFor(layers[0].sourceExtent, out);
  const { shapes, ...result } = await ask(new Worker(new URL('../analysis/overlay-worker.js', import.meta.url), { type: 'module' }), { task, inputs, epsg: plane, out, ...order }, progress, { transfer: inputs.flatMap(buffersOf) });
  return { ...result, shapes: unpack(shapes), epsg: out };
}

/** 入力の属性を横に並べた、フィールドの一覧 */
export const fieldsOf = (sources) => sideBySide(...sources.map(({ layers: [{ fields }] }) => fields));
/** できた図形ごとの、属性の値。a・b：もとになった、それぞれの入力の番号（なければ -1 で、空欄にする） */
export function rowsOf(sources, { a, b }) {
  const [blankA, blankB] = sources.map(({ layers: [{ fields }] }) => fields.map(() => null)), [first, second] = sources.map(({ features }) => features);
  return Array.from(a, (i, k) => [...(first[i]?.values ?? blankA), ...(second[b[k]]?.values ?? blankB)]);
}

/** 設定の下に出す説明：フィールドの名前が短くなること、点ごとの高さがなくなること */
export function writtenNote(sources, format) {
  const [{ layers: [layer], features }] = sources, blanks = sources.slice(1).flatMap(({ layers: [{ fields }] }) => fields.map(() => null));
  return [format === 'shp' && shortenedNote({ encoding: layer.data.encoding, fields: fieldsOf(sources), rows: features.map(({ values }) => [...values, ...blanks]) }), heightNote([layer])].filter(Boolean).join('\n');
}
