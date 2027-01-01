/** ドローン飛行範囲 KML 変換：面の外周を、WGS84 の KML に書き出す */
import { num } from '../core/format.js';
import { signedArea } from '../core/geometry.js';
import { Problem } from '../core/problem.js';
import { uniqueNames } from '../io/columns.js';
import { writeKml } from '../io/kml-writer.js';
import { safeName } from '../io/save-file.js';
import { outlinesOf, placeProblem, polygonItems } from './areas.js';

const BY_NUMBER = '';                            // 「ポリゴンの名前」を、番号で付ける
const sourceBox = ({ layers }) => layers.map(({ sourceExtent }) => sourceExtent).filter(Boolean)[0];
const isMany = ({ area, epsg }) => !!area && !!epsg && outlinesOf(area.features, epsg, epsg).areas.length > 1;

/** ポリゴンごとの名前。field：名前に使うフィールド（BY_NUMBER なら、番号）、title：全体の名前 */
function namesOf(areas, { area: { layers: [{ fields }] }, field }, title) {
  if (areas.length === 1) return [title];
  const column = fields.findIndex(({ name }) => name === field);
  return uniqueNames(areas.map(({ feature }, i) => (column < 0 ? '' : String(feature.values[column] ?? '').trim()) || `${title}_${i + 1}`));
}

export const flightKml = {
  id: 'flightKml', menu: 'vector', group: 'ベクタ変換', label: 'ドローン飛行範囲 KML 変換', icon: 'convert', words: 'DJI Pilot 2 WGS84 EPSG:4326 シェイプファイル',
  hint: '面の外周を、DJI Pilot 2 などで読み込める KML（WGS84）に書き出します', isExport: true,
  parameters: [
    { id: 'area', type: 'source', label: '入力レイヤ（飛行範囲）', items: polygonItems, file: 'areas' },
    { id: 'epsg', type: 'crs', label: '座標系', of: 'area', geographic: true },
    { id: 'split', type: 'choice', label: '書き出し方', value: false, options: () => [[false, '1つの KML にまとめる'], [true, 'ポリゴンごとに、1つずつ KML を作る']], shown: isMany,
      info: ['書き出し方', '範囲ごとに別の飛行ルートを作るときは、「ポリゴンごとに、1つずつ」が便利です。選んだフォルダに、まとめて書き出します。'] },
    { id: 'field', type: 'choice', label: 'ポリゴンの名前', value: BY_NUMBER, forgets: true, options: ({ area }) => [[BY_NUMBER, '番号（_1、_2 …）'], ...(area?.layers.length === 1 ? area.layers[0].fields.map(({ name }) => [name, `フィールド「${name}」`]) : [])], shown: isMany,
      info: ['ポリゴンの名前', 'KML の中の名前になります。1つずつ作るときは、ファイル名のうしろにも付きます。'] },
    { id: 'name', type: 'name', label: 'ファイル名', value: ({ area }) => (area ? `${area.name}_wgs84` : '') },
  ],
  note({ area, epsg }) {
    const { areas, holes } = outlinesOf(area.features, epsg, epsg), hectares = areas.reduce((sum, { ring }) => sum + Math.abs(signedArea(ring)), 0) / 1e4, corners = areas.reduce((sum, { ring }) => sum + ring.length - 1, 0);
    return [`ポリゴン ${num(areas.length)} 個・頂点 ${num(corners)} 点`, sourceBox(area) && Math.max(...sourceBox(area).map(Math.abs)) > 180 && `${num(hectares, 2)} ha`, holes && `穴 ${num(holes)} か所は省きます（外周だけ）`].filter(Boolean).join('・');
  },
  check({ area, epsg }) { return sourceBox(area) ? placeProblem(sourceBox(area), epsg) : 'ポリゴンがありません。'; },
  /** 1つのファイルにまとめるなら、そのファイルの種類 */
  single: (values) => (values.split && isMany(values) ? null : ['KML', '.kml']),
  async run(values, { onProgress }) {
    onProgress('KML を作っています', 0.5);
    const { area, epsg, split, name } = values, { areas } = outlinesOf(area.features, epsg, 4326);
    if (!areas.length) throw new Problem('ポリゴンがありません。');
    const names = namesOf(areas, values, name), named = areas.map(({ ring }, i) => ({ name: names[i], ring }));
    if (!split || areas.length < 2) return { sets: [{ files: { kml: writeKml(name, named) } }], summary: `ポリゴン ${num(areas.length)} 個` };
    const endings = uniqueNames(names.map((each) => safeName(each.startsWith(`${name}_`) ? each.slice(name.length + 1) : each)));
    return { sets: named.map((each, i) => ({ suffix: `_${endings[i]}`, files: { kml: writeKml(each.name, [each]) } })), summary: `${num(areas.length)} 個のファイル` };
  },
};
