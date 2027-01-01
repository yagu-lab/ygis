/** テーブル結合：キー（林班と小班など）の値が同じ行を、CSV や、ほかのレイヤの属性から探して、その項目を加えた、新しいファイルを作る */
import { num } from '../core/format.js';
import { isNumeric } from '../layers/vector-layer.js';
import { epsgOf } from './areas.js';
import { crsProblem, FORMAT, heightNote, renamedNote, sideBySide, vectorItems, vectorSet } from './vectors.js';

const SHOWN = 3;                                 // 一致しなかったキーを、説明に並べる数
const SAMPLE = 2000;                             // キーの見当をつけるときに見る行の数
const MOST_TRIES = 3e6;                          // 名前の違う列どうしでは、組の数 × 表の行の数がこれより多いときは、見当をつけない（時間がかかるため）
const GAP = '\u0000';                            // いくつものキーをつなげる印

/** キーの値を、比べる形にする（空欄は ''）。前後の空白と、全角・半角は区別しない。asNumber：数として比べるか（「01」と 1 も同じとみなす） */
function keyText(value, asNumber) {
  if (value === null || value === undefined) return '';
  const text = String(value).normalize('NFKC').trim(), number = asNumber && text ? Number(text) : NaN;
  return Number.isSafeInteger(number) || (Number.isFinite(number) && !Number.isInteger(number)) ? String(number) : text;
}
/** キーの組 pairs = [[レイヤの列, 表の列]…] → 行の値から、キーを作る関数 [レイヤ用, 表用]。どれかが空欄なら null */
function keyReaders(layer, table, pairs) {
  const asNumber = pairs.map(([a, b]) => isNumeric(layer.fields[a]) || isNumeric(table.fields[b]));
  return [0, 1].map((side) => ({ values }) => {
    const parts = pairs.map((pair, i) => keyText(values[pair[side]], asNumber[i]));
    return parts.includes('') ? null : parts.join(GAP);
  });
}

const sampleOf = ({ features }) => { const step = Math.ceil(features.length / SAMPLE); return features.filter((_, i) => i % step === 0); };
/** 1組の列が、キーとして合う割合（レイヤの行のうち、同じ値が表にあるもの 0〜1）と、表の側で、値が重ならない割合 */
function fitOf(layer, table, pairs) {
  const [ofLayer, ofTable] = keyReaders(layer, table, pairs), rows = sampleOf(layer), keys = table.features.map(ofTable).filter((key) => key !== null), known = new Set(keys);
  return { share: rows.filter((row) => known.has(ofLayer(row))).length / (rows.length || 1), unique: known.size / (keys.length || 1) };
}

/**
 * キーの見当をつける → [[レイヤの列, 表の列]…]。同じ名前の列の、値の合うものから選び、1つでは行が決まらないときは、2つ目・3つ目を足す（林班と小班など）。
 * 同じ名前の列がなければ、値がいちばん合う組にする
 */
function guessKeys(layer, table) {
  const nameOf = ({ name }) => name.normalize('NFKC').trim().toUpperCase(), isKeyLike = (field) => !field.decimals;
  const same = layer.fields.flatMap((field, a) => { const b = table.fields.findIndex((other) => nameOf(other) === nameOf(field)); return b >= 0 && isKeyLike(field) ? [[a, b]] : []; });
  let pairs = [], unique = 0;
  for (const pair of same) {
    const fit = fitOf(layer, table, [...pairs, pair]);
    if (fit.share < 0.1 || fit.unique <= unique) continue;
    pairs = [...pairs, pair];
    ({ unique } = fit);
    if (unique === 1) break;
  }
  if (pairs.length || layer.fields.length * table.fields.length * table.features.length > MOST_TRIES) return pairs.length ? pairs : [[0, 0]];
  const all = layer.fields.flatMap((field, a) => table.fields.flatMap((other, b) => (isKeyLike(field) && isKeyLike(other) ? [{ pair: [a, b], ...fitOf(layer, table, [[a, b]]) }] : [])));
  const best = all.reduce((top, each) => (each.share * each.unique > top.share * top.unique ? each : top), { share: 0, unique: 0 });
  return [best.pair ?? [0, 0]];
}

const kept = new WeakMap();                      // 入力レイヤの値 → 前に結び付けた結果（説明を出すときと、書き出すときに使う）

/** 結び付ける → { fields, rows, encoding, matched：一致した地物の数, missing：一致しなかった地物のキー, repeats：キーが同じため、使わない表の行の数 } */
function joined({ vector, table, keys, columns }) {
  const last = kept.get(vector);
  if (last?.table !== table || last.keys !== keys || last.columns !== columns) {
    const [layer] = vector.layers, { fields } = table.layers[0], [ofLayer, ofTable] = keyReaders(layer, table.layers[0], keys), found = Map.groupBy(table.features, ofTable), missing = [], wanted = new Set();
    found.delete(null);                                                                      // 空欄どうしは、同じとみなさない
    const rows = vector.features.map((feature) => {
      const key = ofLayer(feature), hit = found.get(key)?.[0];
      if (hit) wanted.add(key); else missing.push(key);
      return [...layer.fields.map((_, k) => feature.values[k] ?? null), ...columns.map((k) => hit?.values[k] ?? null)];
    });
    kept.set(vector, { table, keys, columns, value: { fields: sideBySide(layer.fields, columns.map((k) => fields[k])), rows, encoding: layer.data.encoding, matched: rows.length - missing.length, missing, repeats: [...wanted].reduce((sum, key) => sum + found.get(key).length - 1, 0) } });
  }
  return kept.get(vector).value;
}

/** 属性のある、点・線・面のレイヤと、表のレイヤ（'source' の items） */
const withFields = (project) => vectorItems(project).filter(({ layers: [{ fields }] }) => fields.length);
const tableItems = ({ layers }) => layers.filter(({ type }) => type === 'table').map((layer) => ({ name: layer.name, layers: [layer] }));

export const joinTable = {
  id: 'joinTable', group: 'ベクタ管理', label: 'テーブル結合', icon: 'joinTable', words: '属性 結合 ジョイン CSV Excel 台帳 キー 表 dbf',
  hint: 'CSV などの表のフィールドを、林班・小班などのキーで、レイヤの属性に加えます（新しいファイルを作ります）',
  given({ selected, layers }) {
    const tables = selected?.type === 'table' ? [selected] : layers.filter(({ type }) => type === 'table');
    return { ...(selected?.type === 'vector' && { vector: [selected] }), ...(tables.length === 1 && { table: tables }) };       // 表のレイヤが1つだけなら、それを相手にしておく
  },
  parameters: [
    { id: 'vector', type: 'source', label: '入力レイヤ', items: withFields, file: 'shapes', one: true },
    { id: 'table', type: 'source', label: '結合する表', blank: '表を選んでください', items: (project) => [...tableItems(project), ...withFields(project)], file: 'tables', one: true,
      info: ['結合する表', '座標のない CSV は、画面にドラッグ＆ドロップすると、表のレイヤになり、ここで選べます。「ファイル…」で、CSV・TSV・テキスト・.dbf を直接選ぶこともできます。', 'Excel の表は、Excel で「CSV」の形式にして保存してください。', 'ほかのレイヤの属性も、表として使えます。'] },
    { id: 'keys', type: 'keys', label: 'キー（同じ値の行を探すフィールド）', of: ['vector', 'table'], sides: ['入力レイヤのキー', '結合する表のキー'], guess: guessKeys, shown: ({ table }) => !!table,
      info: ['キー', '左側に入力レイヤの照合キーを、右側に結合する表の照合キーを選びます。この2つの値が同じ行を、結び付けます。', '林班と小班のように、組にすると1つに決まるときは、「キーを追加」で、2つ以上にします。', '前後の空白と、全角・半角は区別しません。どちらかが数値のフィールドのときは、数として比べます（「01」と 1 は同じ）。'] },
    { id: 'columns', type: 'columns', label: '加えるフィールド', of: 'table', except: 'keys', shown: ({ table }) => !!table },
    FORMAT,
    { id: 'name', type: 'name', label: '名前', value: ({ vector }) => (vector ? `${vector.name}_join` : '') },
  ],
  note(values) {
    const { matched, missing, repeats, ...rest } = joined(values), shown = [...new Set(missing.filter((key) => key))].slice(0, SHOWN).map((key) => key.replaceAll(GAP, '-'));
    return [`一致 ${num(matched)} 件・一致なし ${num(missing.length)} 件${shown.length ? `（${shown.join('、')}${shown.length < missing.length ? ' など' : ''}）` : ''}`,
      repeats && `表に、キーの同じ行が ${num(repeats)} 行余分にあります。はじめの行の値を加えます。`, values.format === 'shp' && renamedNote(rest), heightNote(values.vector.layers)].filter(Boolean).join('\n');
  },
  check: (values, project) => crsProblem(values.vector.layers, project) || (joined(values).matched ? '' : 'キーの値が、1件も一致しません。「キー」を選び直してください。'),
  async run({ format, name, ...values }, { project, onProgress }) {
    onProgress('結合しています', 0.3);
    const { layers: [layer], features } = values.vector, { fields, rows, encoding, matched, missing } = joined(values), { geometry, style } = layer;
    return { sets: [vectorSet({ name, format, geometry, fields, shapes: features.map(({ source }) => source), rows, epsg: epsgOf(layer, project.epsg), encoding, style })], summary: `一致 ${num(matched)} 件・一致なし ${num(missing.length)} 件` };
  },
};
