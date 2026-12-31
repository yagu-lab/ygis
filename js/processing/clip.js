/** クリップ：点・線・面を、型の面の内側だけ残して切り抜き、新しいファイルを作る。属性は、入力レイヤのものだけを引き継ぐ */
import { num } from '../core/format.js';
import { Problem } from '../core/problem.js';
import { polygonItems } from './areas.js';
import { OLD_NUMBERS, overlay, pairProblem, writtenNote } from './overlay-job.js';
import { FORMAT, vectorItems, vectorSet } from './vectors.js';

export const clip = {
  id: 'clip', menu: 'vector', group: 'ベクタ解析', label: 'クリップ', icon: 'clip', words: '切り抜き 型抜き くり抜く 切り取り ポリゴン clip',
  hint: '点・線・面を、別の面のレイヤの形に切り抜いて、新しいファイルを作ります',
  parameters: [
    { id: 'vector', type: 'source', label: '入力レイヤ', items: vectorItems, file: 'shapes', one: true, info: ['入力レイヤ', '作業道・小班・調査点など、切り抜かれる側のレイヤです。属性と見た目は、このレイヤのものを引き継ぎます。', OLD_NUMBERS] },
    { id: 'mask', type: 'source', label: '切り抜く形（面）', unlike: 'vector', blank: '面のレイヤを選んでください', items: polygonItems, file: 'areas', one: true, info: ['切り抜く形', '事業区域や流域などの面です。面がいくつもあれば、すべての面の内側を残します。', '先に「地物を選択」で面を選んでおくと、その面だけで切り抜けます。'] },
    FORMAT,
    { id: 'name', type: 'name', label: '名前', value: ({ vector }) => (vector ? `${vector.name}_クリップ` : '') },
  ],
  note: ({ vector, format }) => writtenNote([vector], format),
  check: ({ vector, mask }, project) => pairProblem([vector, mask], project),
  async run({ vector, mask, format, name }, progress) {
    const { layers: [{ geometry, fields, data, style }], features } = vector, { shapes, a, epsg } = await overlay('clip', [vector, mask], {}, progress);
    if (!shapes.length) throw new Problem('「入力レイヤ」と「切り抜く形」が、重なっていません。');
    return { sets: [vectorSet({ name, format, geometry, fields, shapes, rows: Array.from(a, (i) => features[i].values), epsg, encoding: data.encoding, style })], summary: `${num(features.length)} 件のうち ${num(shapes.length)} 件が残りました` };
  },
};
