/** インターセクトとユニオン：2つのレイヤを重ねて、両方の属性を持つ、新しいファイルを作る。インターセクトは重なった所だけ、ユニオンは重なっていない所も残す */
import { num } from '../core/format.js';
import { Problem } from '../core/problem.js';
import { polygonItems } from './areas.js';
import { fieldsOf, OLD_NUMBERS, overlay, pairProblem, rowsOf, writtenNote } from './overlay-job.js';
import { FORMAT, vectorItems, vectorSet } from './vectors.js';

/** 2つのツールの違い：入力レイヤ1と2の説明 first・second、名前に付ける文字 suffix、重なっていない所も残すか isUnion、ほかはツールの説明（js/processing/index.js） */
const make = ({ first, second, suffix, isUnion, ...tool }) => ({
  menu: 'vector', group: 'ベクタ解析', ...tool,
  parameters: [
    { id: 'vector', type: 'source', label: '入力レイヤ1', file: isUnion ? 'areas' : 'shapes', one: true, info: ['入力レイヤ1', first, OLD_NUMBERS], items: isUnion ? polygonItems : vectorItems },
    { id: 'area', type: 'source', label: '入力レイヤ2（面）', unlike: 'vector', blank: '面のレイヤを選んでください', items: polygonItems, file: 'areas', one: true, info: ['入力レイヤ2', second] },
    { id: 'least', type: 'number', label: '省く面の大きさ', unit: '㎡', beside: () => '㎡ 未満', min: 0, max: 1e6, value: 0, shown: ({ vector }) => vector?.layers[0].geometry === 'polygon',
      info: ['省く面の大きさ', '2つのレイヤの境が少しずれていると、細い切れ端がたくさんできます。これより小さい面を省けます。0 なら、すべて残します。', '重なっていない地物は、小さくても、そのまま残します。'] },
    FORMAT,
    { id: 'name', type: 'name', label: '名前', value: ({ vector }) => (vector ? `${vector.name}_${suffix}` : '') },
  ],
  note: ({ vector, area, format }) => writtenNote([vector, area], format),
  check: ({ vector, area }, project) => pairProblem([vector, area], project, { isUnion }),
  async run({ vector, area, least, format, name }, progress) {
    const sources = [vector, area], { layers: [{ geometry, data, style }] } = vector, { dropped, ...made } = await overlay('overlap', sources, { isUnion, least }, progress, { isUnion });
    if (!made.shapes.length) throw new Problem(dropped ? 'できた面が、どれも「省く面の大きさ」より小さくなりました。' : '「入力レイヤ1」と「入力レイヤ2」が、重なっていません。');
    const both = made.a.filter((i, k) => i >= 0 && made.b[k] >= 0).length;
    return {
      sets: [vectorSet({ name, format, geometry, fields: fieldsOf(sources), shapes: made.shapes, rows: rowsOf(sources, made), epsg: made.epsg, encoding: data.encoding, style })],
      summary: `${num(made.shapes.length)} 件${isUnion ? `（重なった所 ${num(both)} 件）` : ''}${dropped ? `・省いた面 ${num(dropped)} 個` : ''}`,
    };
  },
});

export const intersect = make({
  id: 'intersect', label: 'インターセクト', icon: 'intersect', words: '交差 重なり 共通部分 重ね合わせ 按分 intersection',
  hint: '2つのレイヤの重なった所だけを取り出し、両方の属性を付けて、新しいファイルを作ります',
  first: '切り抜かれる元のデータです。見た目は、このレイヤのものを引き継ぎます。', second: '切り抜く型（枠）になるデータです。1つの地物が、いくつもの面と重なるときは、面ごとに分かれます。', suffix: 'int', isUnion: false,
});
export const union = make({
  id: 'union', label: 'ユニオン', icon: 'union', words: '統合 重ね合わせ 合成 union',
  hint: '2つの面のレイヤを重ねて、境で切り分け、両方の属性を付けて、新しいファイルを作ります',
  first: '合体させる1つ目のデータです。見た目は、このレイヤのものを引き継ぎます。', second: '合体させる2つ目のデータです。重なっていない所では、相手のレイヤの属性は空欄になります。', suffix: 'uni', isUnion: true,
});
