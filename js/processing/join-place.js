/** 空間結合：位置の関係（交差する・中に含む・最も近いなど）で、ほかのレイヤの地物を探し、その項目を加えた、新しいファイルを作る。地物の数は、入力レイヤと同じになる */
import { RELATIONS } from '../analysis/relations.js';
import { num, placesOf } from '../core/format.js';
import { isNumeric } from '../layers/vector-layer.js';
import { epsgOf } from './areas.js';
import { inputProblem, overlay } from './overlay-job.js';
import { FORMAT, heightNote, renamedNote, sideBySide, vectorItems, vectorSet } from './vectors.js';

const FARTHEST = 1e5;                            // 「最も近い」で探す距離の上限 m
const MOST_PLACES = 6;                           // 合計に残す、小数のけた数の上限
const COUNT = { name: '件数', type: 'N', length: 10, decimals: 0 }, GAP = { name: '距離', type: 'N', length: 12, decimals: 2 };
const RELATED = ['meets', 'contains', 'within'];

const isNearest = ({ relation }) => relation === 'nearest', isSummed = (values) => !isNearest(values) && values.many === 'sum';
const geometryOf = (source) => source?.layers[0].geometry;
/** 選べる条件（「中に含む」は、含む側が面のときだけ） */
const relationsFor = ({ vector, other }) => [...RELATED.filter((id) => !RELATIONS[id].needs || geometryOf(RELATIONS[id].needs === 'target' ? vector : other) === 'polygon').map((id) => [id, RELATIONS[id].label]), ['nearest', '最も近い']];

const rounded = (value, digits) => Number(value.toFixed(digits));
/** 数値の並び → [合計, 平均]（空欄は数えない。1つもなければ、どちらも空欄） */
function totals(values) {
  const found = values.filter((value) => value !== null && value !== undefined).map(Number), digits = Math.min(MOST_PLACES, Math.max(0, ...found.map(placesOf))), sum = found.reduce((total, value) => total + value, 0);
  return found.length ? [rounded(sum, digits), rounded(sum / found.length, digits + 2)] : [null, null];
}

/** 組を探すときの条件（overlay-plan.js の planPairs） */
function pairing({ vector, other, ...values }) {
  const places = vector.layers[0].data === other.layers[0].data ? new Map(other.features.map((feature, i) => [feature, i])) : null;
  return { reach: isNearest(values) ? values.reach : null, twins: places && vector.features.map((feature) => places.get(feature)) };
}

/** 加えるフィールド */
function addedFields(values) {
  const chosen = values.columns.map((k) => values.other.layers[0].fields[k]), free = { type: 'N', length: 0, decimals: 0 };
  return isSummed(values) ? [COUNT, ...chosen.flatMap(({ name }) => [{ name: `計_${name}`, ...free }, { name: `均_${name}`, ...free }])] : [...chosen, ...(isNearest(values) ? [GAP] : [])];
}
const allFields = (values) => sideBySide(values.vector.layers[0].fields, addedFields(values));

export const joinPlace = {
  id: 'joinPlace', group: 'ベクタ管理', label: '空間結合', icon: 'joinPlace', words: '場所で結合 位置 属性 重なる 最も近い 件数 合計 集計 spatial join',
  hint: '重なる・含む・最も近いなど、位置の関係で、ほかのレイヤのフィールドを属性に加えます（新しいファイルを作ります）',
  given: ({ selected }) => (selected?.type === 'vector' ? { vector: [selected] } : {}),
  parameters: [
    { id: 'vector', type: 'source', label: '入力レイヤ', items: vectorItems, file: 'shapes', one: true, info: ['入力レイヤ', 'フィールドを加える側のレイヤです。できあがりの地物の数・形・見た目は、このレイヤと同じになります。'] },
    { id: 'other', type: 'source', label: '結合するレイヤ', unlike: 'vector', blank: 'レイヤを選んでください', items: vectorItems, file: 'shapes', one: true, info: ['結合するレイヤ', 'フィールドを取り出す側のレイヤです。', '入力レイヤと同じレイヤも選べます（自分自身とは、結び付けません）。'] },
    { id: 'relation', type: 'choice', label: '条件（結合するレイヤの地物と）', value: 'meets', options: relationsFor,
      info: ['条件', '交差する：重なるか、触れるもの。', '中に含む：入力レイヤの面の中に、すっぽり入るもの（小班の中の調査点など）。', '中に含まれる：入力レイヤの地物を、すっぽり含む面。', '最も近い：間の距離が一番短いもの（同じ距離なら、並びが先のもの）。その距離（m）も、属性に加えます。'] },
    { id: 'reach', type: 'number', label: '探す距離の上限', beside: () => 'm', min: 0, max: FARTHEST, value: 1000, shown: isNearest },
    { id: 'many', type: 'choice', label: '当てはまるものが、いくつもあるとき', value: 'largest', options: () => [['largest', '重なりが一番大きい 1 件の値を加える'], ['sum', '件数と、数値の合計・平均を加える']], shown: (values) => !isNearest(values),
      info: ['いくつもあるとき', '重なりの大きさは、面どうしでは面積、線と面では長さで比べます。境が触れているだけのものは、除きます。', '点のように大きさを比べられないときは、並びが先のものになります。', '「合計・平均」は、数値のフィールドだけです。空欄は数えません。'] },
    { id: 'columns', type: 'columns', label: '加えるフィールド', of: 'other', accepts: (field, values) => !isSummed(values) || isNumeric(field), mayBeEmpty: (values) => isSummed(values) || isNearest(values), shown: ({ other }) => !!other },
    FORMAT,
    { id: 'name', type: 'name', label: '名前', value: ({ vector }) => (vector ? `${vector.name}_sjoin` : '') },
  ],
  note(values) {
    const { vector: { layers: [layer], features }, format } = values, added = addedFields(values), blanks = added.map(() => null);
    return [isSummed(values) && `加わるフィールド：${added.map(({ name }) => name).join('、')}${added.length > 1 ? '（計＝合計、均＝平均）' : ''}`,
      format === 'shp' && renamedNote({ encoding: layer.data.encoding, fields: allFields(values), rows: features.map(({ values: own }) => [...own, ...blanks]) }), heightNote([layer])].filter(Boolean).join('\n');
  },
  check: (values, project) => inputProblem([values.vector, values.other], project, pairing(values)),
  async run({ format, name, ...values }, progress) {
    const { vector, other, relation, reach, columns } = values, { layers: [layer], features } = vector;
    const { a, b, gaps } = await overlay('relate', [vector, other], { relation, reach, isAll: isSummed(values) }, progress, pairing(values)), found = Map.groupBy(a.keys(), (k) => a[k]);
    const rows = features.map(({ values: own }, i) => {
      const hits = found.get(i) ?? [], valuesOf = (column) => hits.map((k) => other.features[b[k]].values[column] ?? null);
      return [...own, ...(isSummed(values) ? [hits.length, ...columns.flatMap((column) => totals(valuesOf(column)))] : [...columns.map((column) => valuesOf(column)[0] ?? null), ...(isNearest(values) ? [hits.length ? gaps[hits[0]] : null] : [])])];
    });
    return {
      sets: [vectorSet({ name, format, geometry: layer.geometry, fields: allFields(values), shapes: features.map(({ source }) => source), rows, epsg: epsgOf(layer, progress.project.epsg), encoding: layer.data.encoding, style: layer.style })],
      summary: `一致 ${num(found.size)} 件・一致なし ${num(features.length - found.size)} 件`,
    };
  },
};
