/** 点・線・面のデータから、新しいデータを作るツールに共通の部品 */
import { uniqueNames } from '../io/columns.js';
import { encodingFor, isLongName, nameExample, nameLimit, renamedIn, writtenNames } from '../io/dbf.js';
import { encodeLayer } from '../io/export-layer.js';
import { renameFields } from '../layers/vector-layer.js';
import { epsgOf, placeProblem } from './areas.js';

/** 入力にできるレイヤの一覧（js/ui/tool-dialog.js の 'source' と 'layers' の items） */
export const vectorItems = ({ layers }) => layers.filter(({ type, features }) => type === 'vector' && features.length).map((layer) => ({ name: layer.name, layers: [layer] }));

/** 「ファイル形式」の欄 */
export const FORMAT = { id: 'format', type: 'choice', label: 'ファイル形式', value: 'shp', options: () => [['shp', 'シェイプファイル（.shp）'], ['geojson', 'GeoJSON（.geojson）']],
  info: ['ファイル形式', `シェイプファイルのフィールド名は、${nameLimit('shift_jis')}までに短くなります（${nameExample('shift_jis')}）。文字コードが UTF-8 のデータでは、${nameLimit('utf-8')}までです。`, 'GeoJSON では、長い名前のまま書き出せます。'] };

/** いくつかのフィールドの一覧を、横に並べて1つにする（同じ名前の2つ目からは、番号を付ける） */
export function sideBySide(...lists) {
  const fields = lists.flat(), names = uniqueNames(fields.map(({ name }) => name));
  return fields.map((field, k) => ({ ...field, name: names[k] }));
}

/** もとの encoding（文字コード）と、書き出す fields・rows → シェイプファイルにすると変わる、フィールドの名前の説明（なければ空） */
export function renamedNote({ encoding, fields, rows }) {
  const code = encodingFor({ encoding, fields }, rows), { long, same } = Object.groupBy(renamedIn(fields, writtenNames(fields, code)), ([name]) => (isLongName(name, code) ? 'long' : 'same')), listOf = (pairs) => pairs.map((pair) => pair.join(' → ')).join('、');
  return [long && `シェイプファイルのフィールド名は、${nameLimit(code)}までです（${nameExample(code)}）。\n短くなるフィールド：${listOf(long)}`, same && `シェイプファイルでは区別できない名前に、番号を付けます：${listOf(same)}`].filter(Boolean).join('\n');
}

/** 点ごとの Z 値・M 値が、なくなることの説明（なければ空） */
export const heightNote = (layers) => (layers.some(({ data }) => data.extra) ? '点ごとの高さ（Z 値）と計測値（M 値）は、書き出しません。' : '');

/** 入力のレイヤの座標系が分からないか、値と合わないときの、理由（よければ空） */
export function crsProblem(layers, project) {
  const known = layers.map(({ epsg }) => epsg).find(Boolean) ?? project.epsg;
  for (const layer of layers) {
    const epsg = epsgOf(layer, known), trouble = !epsg ? '座標系の情報（.prj）がありません。先に、レイヤとして開いて、座標系を選んでください。' : layer.sourceExtent ? placeProblem(layer.sourceExtent, epsg) : '';
    if (trouble) return `${layer.name}：${trouble}`;
  }
  return '';
}

/** 書き出すファイル1組（js/processing/index.js の sets の1つ）。encoding：もとの文字コード、style：見た目（フィールドの名前が短くなれば、それに合わせる）、ほかは encodeLayer と同じ */
export function vectorSet({ encoding, style, ...layer }) {
  const { files, cut, renamed } = encodeLayer({ ...layer, encoding: encodingFor({ encoding, fields: layer.fields }, layer.rows) });
  return { files, cut, style: renameFields(style, renamed) };
}
