/** ベクタレイヤのマージ：同じ種類（点・線・面）のレイヤを、1つにつなげて、新しいファイルを作る。属性は、名前の同じフィールドを1つにまとめる */
import { text } from '../analysis/expression.js';
import { getCrs, transformer } from '../core/crs.js';
import { num } from '../core/format.js';
import { mapPoints } from '../core/geometry.js';
import { inTurns } from '../core/turns.js';
import { uniqueNames } from '../io/columns.js';
import { GEOMETRY_NAMES, isNumeric, isWhole } from '../layers/vector-layer.js';
import { epsgOf } from './areas.js';
import { crsProblem, FORMAT, heightNote, renamedNote, vectorItems, vectorSet } from './vectors.js';

const ORIGIN = 'レイヤ';                         // 元のレイヤの名前を入れるフィールド
const idOf = (name) => name.normalize('NFKC').trim().toUpperCase();
const kindOf = (field) => (isNumeric(field) ? 'N' : 'DL'.includes(field.type) ? field.type : 'C');

/** 同じ名前のフィールドを1つにした、型と長さ。種類が違えば、文字にする */
function blend(fields) {
  const kinds = new Set(fields.map(kindOf)), [type] = kinds, longest = Math.max(...fields.map((field) => ('CNF'.includes(field.type) ? field.length : field.type === 'I' ? 11 : 0)));
  if (kinds.size > 1 || type === 'C') return { type: 'C', length: kinds.size > 1 ? 0 : longest, decimals: 0 };
  if (type !== 'N') return { type, length: fields[0].length, decimals: 0 };
  const isFree = fields.some((field) => !field.decimals && !isWhole(field));                   // 小数のけた数の決まっていないものがあれば、値に合わせる
  return { type, length: isFree ? 0 : longest, decimals: isFree ? 0 : Math.max(...fields.map(({ decimals }) => decimals)) };
}

/** レイヤごとのフィールドを、名前（大文字・小文字と、全角・半角は区別しない）でまとめる → [{ name, type, length, decimals, from：レイヤの番号 → 列の番号, isMixed：種類の違うものを、文字にしたか }] */
function blendAll(layers) {
  const found = new Map();
  layers.forEach(({ fields }, i) => fields.forEach(({ name }, k) => {
    let id = idOf(name);
    while (found.get(id)?.from.has(i)) id += '_';                                           // 1つのレイヤの中では、別のフィールドのまま
    if (!found.has(id)) found.set(id, { name, from: new Map() });
    found.get(id).from.set(i, k);
  }));
  return [...found.values()].map(({ name, from }) => {
    const fields = [...from].map(([i, k]) => layers[i].fields[k]);
    return { name, from, isMixed: new Set(fields.map(kindOf)).size > 1, ...blend(fields) };
  });
}

const kept = new WeakMap();                      // 選んだレイヤ → 前にまとめた属性（説明を出すときと、書き出すときに使う）

/** 属性をまとめる → { fields, rows, encoding, mixed：文字にしたフィールドの名前 }。given = { groups：[{ layer, features }] }、withOrigin：元のレイヤの名前を加えるか */
function attributesOf(given, withOrigin) {
  if (kept.get(given)?.withOrigin !== withOrigin) {
    const { groups } = given, layers = groups.map(({ layer }) => layer), blended = blendAll(layers), names = uniqueNames([...blended.map(({ name }) => name), ...(withOrigin ? [ORIGIN] : [])]);
    const rows = groups.flatMap(({ layer, features }, i) => features.map(({ values }) => [
      ...blended.map(({ from, isMixed }) => { const value = values[from.get(i)] ?? null; return isMixed && value !== null ? text(value) : value; }), ...(withOrigin ? [layer.name] : []),
    ]));
    const fields = names.map((name, k) => ({ type: 'C', length: 0, decimals: 0, ...blended[k], name })).map(({ name, type, length, decimals }) => ({ name, type, length, decimals }));
    kept.set(given, { withOrigin, value: { fields, rows, mixed: blended.filter(({ isMixed }) => isMixed).map(({ name }) => name), encoding: layers.every(({ data }) => data.encoding === 'shift_jis') ? 'shift_jis' : 'utf-8' } });
  }
  return kept.get(given).value;
}

/** 書き出す座標系：基準（1つ目）のレイヤのもの。分からなければ、分かっているもの */
const targetOf = (layers, project) => layers.map(({ epsg }) => epsg).find(Boolean) ?? epsgOf(layers[0], project.epsg);

export const mergeLayers = {
  id: 'mergeLayers', menu: 'vector', group: 'ベクタ管理', label: 'ベクタレイヤのマージ', icon: 'mergeLayers', words: '結合 統合 つなげる まとめる 合体 シェイプファイル GeoJSON',
  hint: '同じ種類（点・線・面）のレイヤを、1つにつなげて、新しいファイルを作ります',
  parameters: [
    { id: 'layers', type: 'layers', label: '入力レイヤ', items: vectorItems, file: 'shapes',
      info: ['入力レイヤ', '点・線・面の同じものを、2つ以上選びます。レイヤパネルで選んでいるレイヤには、はじめからチェックが付きます。', '基準：できあがりの座標系と見た目（シンボル）を、どのレイヤのものにするかの印です。', '名前の同じフィールドは、1つにまとめます。片方にしかないフィールドは、もう片方の地物では空欄になります。'] },
    { id: 'origin', type: 'check', label: '元のレイヤの名前を、属性に加える', value: true },
    FORMAT,
    { id: 'name', type: 'name', label: '名前', value: ({ layers }) => (layers ? `${layers.name}_mrg` : '') },
  ],
  note({ layers: given, origin, format }, project) {
    const { groups, layers } = given, epsg = targetOf(layers, project), moved = layers.filter((layer) => epsgOf(layer, epsg) !== epsg).map((layer) => layer.name), attributes = attributesOf(given, origin);
    return [`${GEOMETRY_NAMES[layers[0].geometry]} ${groups.map(({ features }) => num(features.length)).join(' ＋ ')} ＝ ${num(attributes.rows.length)} 件`,
      moved.length && `${getCrs(epsg).short} に変換するレイヤ：${moved.join('、')}`, attributes.mixed.length && `数字と文字などが混ざるため、文字にするフィールド：${attributes.mixed.join('、')}`,
      format === 'shp' && renamedNote(attributes), heightNote(layers)].filter(Boolean).join('\n');
  },
  check: ({ layers: { layers } }, project) => crsProblem(layers, project),
  async run({ layers: given, origin, format, name }, { project, ...progress }) {
    const { groups, layers } = given, { geometry, style } = layers[0], epsg = targetOf(layers, project), { fields, rows, encoding } = attributesOf(given, origin), shapes = [];
    for (const { layer, features } of groups) {
      const convert = transformer(epsgOf(layer, epsg), epsg);
      await inTurns(features, ({ source }) => { shapes.push(source && mapPoints(geometry, source, convert)); }, progress, `${layer.name} をつなげています`);
    }
    return { sets: [vectorSet({ name, format, geometry, fields, shapes, rows, epsg, encoding, style })], summary: `${layers.length} レイヤ・${num(rows.length)} 件` };
  },
};
