/** バッファー：点・線・面から、決まった幅だけ離れた所までの面を作る。面では、内側へ縮めることも、縁に沿った帯だけにすることもできる */
import { num } from '../core/format.js';
import { Problem } from '../core/problem.js';
import { isNumeric } from '../layers/vector-layer.js';
import { inputProblem, overlay, writtenNote } from './overlay-job.js';
import { FORMAT, vectorItems, vectorSet } from './vectors.js';

const FARTHEST = 1e5;                            // 入れられる幅の上限 m
const FILL_OPACITY = 0.5;                        // できた面の、塗りの濃さ（下の地図も見えるように）
const GROWTH = { point: 80, line: 8, polygon: 2 };                 // できる面の頂点が、もとの頂点の何倍になるかの目安（計算できる大きさかどうかを、先に知らせるため）
const MOST_LOAD = 1e9;                           // 1つの面の、輪の数 × 頂点の数がこれより多いと、地図に描く準備に、とても時間がかかる
const NUMBER = { name: '番号', type: 'N', length: 10, decimals: 0 };

const layerOf = ({ vector }) => vector?.layers[0];
const isArea = (values) => layerOf(values)?.geometry === 'polygon', isInner = (values) => isArea(values) && values.side === 'inner';
const numbersOf = (layer) => layer?.fields.flatMap((field, k) => (isNumeric(field) ? [[k, field.name]] : [])) ?? [];
/** 地物ごとの幅 m（内側へ縮めるなら負。使える数字が入っていなければ 0） */
const distancesOf = (values) => values.vector.features.map(({ values: own }) => {
  const width = values.by === 'field' ? Number(own[values.field]) : values.distance;
  return width > 0 && width <= FARTHEST ? width * (isInner(values) ? -1 : 1) : 0;
});

export const buffer = {
  id: 'buffer', menu: 'vector', group: 'ベクタ解析', label: 'バッファー', icon: 'buffer', words: '緩衝 保護帯 離隔 影響範囲 周囲 広げる 縮める オフセット buffer',
  hint: '点・線・面から、決まった幅までの範囲を面にして、新しいファイルを作ります',
  parameters: [
    { id: 'vector', type: 'source', label: '入力レイヤ', items: vectorItems, file: 'shapes', one: true },
    { id: 'by', type: 'choice', label: '幅の決め方', value: 'same', options: (values) => [['same', 'すべて同じ幅'], ...(numbersOf(layerOf(values)).length ? [['field', '地物ごとに、フィールドの値を使う']] : [])] },
    { id: 'distance', type: 'number', label: '幅', beside: () => 'm', min: 0.01, max: FARTHEST, value: 10, shown: ({ by }) => by === 'same', info: ['幅', '地図の上の、水平の距離です（斜面に沿った長さではありません）。線では、片側の幅です。'] },
    { id: 'field', type: 'choice', label: '幅（m）の入ったフィールド', forgets: true, options: (values) => numbersOf(layerOf(values)), shown: ({ by }) => by === 'field', info: ['幅の入ったフィールド', '地図の上の、水平の距離です（斜面に沿った長さではありません）。線では、片側の幅です。', '空欄や 0 以下の地物では、面を作りません。'] },
    { id: 'side', type: 'choice', label: '作る側', value: 'outer', options: () => [['outer', '外側へ広げる'], ['inner', '内側へ縮める']], shown: isArea, info: ['作る側', '「内側へ縮める」では、境から決まった幅だけ離れた、内側の面を作ります（境からの離隔をとるとき）。幅が足りない細い面は、なくなります。'] },
    { id: 'isBand', type: 'check', label: '境に沿った帯だけにする', value: false, shown: isArea },
    { id: 'isFlat', type: 'check', label: '線の端を平らにする', value: false, shown: (values) => layerOf(values)?.geometry === 'line' },
    { id: 'isMerged', type: 'check', label: '結果を融合する', value: false, info: ['結果を融合する', '重なり合う面を、境目のない1つの面にまとめます。', '元の属性は付かず、番号だけが付きます。'] },
    FORMAT,
    { id: 'name', type: 'name', label: '名前', value: (values) => (values.vector ? `${values.vector.name}_buf${isInner(values) ? 'in' : ''}${values.by === 'same' && values.distance > 0 ? `${values.distance}m` : ''}` : '') },
  ],
  note: ({ vector, isMerged, format }) => (isMerged ? '融合した面には、元の属性は付きません（番号だけが付きます）。' : writtenNote([vector], format)),
  check: (values, project) => inputProblem([values.vector], project, { growth: GROWTH[layerOf(values).geometry] }) || (distancesOf(values).some(Boolean) ? '' : '選んだフィールドに、0 より大きい数字が入っていません。'),
  async run({ format, name, ...values }, progress) {
    const { vector, isBand, isFlat, isMerged } = values, { layers: [layer], features } = vector, { fields, data, style, geometry } = layer, distances = distancesOf(values), wanted = distances.filter(Boolean).length;
    const { shapes, a, epsg } = await overlay('buffer', [vector], { distances: Float64Array.from(distances), geometry: 'polygon', isMerged, isBand: isBand && isArea(values), isFlat: isFlat && geometry === 'line' }, progress);
    if (!shapes.length) throw new Problem('幅が大きすぎて、内側に面が残りませんでした。');
    if (isMerged && shapes.some(([rings]) => rings.length * rings.reduce((sum, ring) => sum + ring.length, 0) > MOST_LOAD)) throw new Problem('融合した面が複雑すぎて、地図に描けません。地物を選んで、何回かに分けてください。');
    const set = isMerged ? { fields: [NUMBER], rows: shapes.map((_, i) => [i + 1]) } : { fields, rows: Array.from(a, (i) => features[i].values), encoding: data.encoding };
    return {
      sets: [{ ...vectorSet({ name, format, geometry: 'polygon', shapes, epsg, style: { ...style, ...(geometry === 'line' && { fillColor: style.color }), fill: true, fillOpacity: FILL_OPACITY, labels: false }, ...set }), ...(!isInner(values) && { under: layer }) }],
      summary: [`${num(shapes.length)} 件`, wanted < features.length && `幅がなく、作らなかった地物 ${num(features.length - wanted)} 件`, !isMerged && shapes.length < wanted && `面ができなかった地物 ${num(wanted - shapes.length)} 件`].filter(Boolean).join('・'),
    };
  },
};
