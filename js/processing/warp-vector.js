/** ベクタ投影変換：点・線・面の座標系を変えて、新しいシェイプファイルか GeoJSON を作る。属性は、そのまま引き継ぐ */
import { getCrs, isSameFrame, transformer } from '../core/crs.js';
import { num } from '../core/format.js';
import { mapPoints } from '../core/geometry.js';
import { encodingFor } from '../io/dbf.js';
import { encodeLayer } from '../io/export-layer.js';
import { GEOMETRY_NAMES } from '../layers/vector-layer.js';
import { placeProblem } from './areas.js';
import { fromOf, tagOf, targetOf } from './warp-raster.js';

const vectorItems = ({ layers }) => layers.filter(({ type, features }) => type === 'vector' && features.length).map((layer) => ({ name: layer.name, layers: [layer] }));

export const warpVector = {
  id: 'warpVector', menu: 'vector', group: 'ベクタ管理', label: 'ベクタ投影変換', icon: 'warp', words: '再投影 座標系 CRS 系 平面直角 緯度経度 UTM WGS84 シェイプファイル GeoJSON',
  hint: '点・線・面の座標系を変えて、新しいファイルを作ります',
  parameters: [
    { id: 'vector', type: 'source', label: '入力レイヤ', items: vectorItems, file: 'shapes', mixed: true },
    { id: 'from', type: 'crs', label: '変換元の座標系', of: 'vector', geographic: true, others: true },
    { id: 'to', type: 'crs', label: '変換先の座標系', geographic: true, others: true,
      value: ({ vector, from }, project) => { const epsg = targetOf(vector?.layers, from, project); return from && epsg && isSameFrame(from, epsg) ? 4326 : epsg; },
      info: ['変換先の座標系', 'YGIS では、座標系の違うレイヤも、変換せずに正しい位置に重なります。ほかのソフトに渡すときなど、ファイルの座標系を変えたいときに使います。', 'JGD2000 と JGD2011 の間の、地震による地面の動き（場所により数 cm〜数 m）は補正しません。'] },
    { id: 'format', type: 'choice', label: 'ファイル形式', value: 'shp', options: () => [['shp', 'シェイプファイル（.shp）'], ['geojson', 'GeoJSON（.geojson）']] },
    { id: 'name', type: 'name', label: ({ vector }) => (vector?.layers.length > 1 ? '名前のうしろに付ける文字' : '名前'), value: ({ vector, to }) => (vector ? `${vector.layers.length > 1 ? '' : vector.name}_${tagOf(to)}` : '') },
  ],
  note: ({ vector: { layers, features } }) => [layers.length > 1 ? layers.map((layer) => `${layer.name}：${GEOMETRY_NAMES[layer.geometry]} ${num(layer.features.length)} 件`).join('\n') : `${GEOMETRY_NAMES[layers[0].geometry]} ${num(features.length)} 件`,
    layers.some(({ data }) => data.extra) && '点ごとの高さ（Z 値）と計測値（M 値）は、書き出しません。'].filter(Boolean).join('\n'),
  check({ vector: { layers }, from, to }) {
    if (layers.every((layer) => fromOf(layer, from) === to)) return '変換元と変換先が、同じ座標系です。「変換先の座標系」を選んでください。';
    return layers.map((layer) => layer.sourceExtent && placeProblem(layer.sourceExtent, fromOf(layer, from))).find(Boolean) || '';
  },
  async run({ vector: { layers, features: chosen }, from, to, format, name }, { onProgress }) {
    onProgress('座標を変換しています', 0.3);
    const sets = layers.map((layer) => {
      const convert = transformer(fromOf(layer, from), to), { geometry, fields, data, style, name: own } = layer, features = layers.length > 1 ? layer.features : chosen, rows = features.map(({ values }) => values);
      const { files, cut } = encodeLayer({ name: own, format, geometry, fields, shapes: features.map(({ source }) => source && mapPoints(geometry, source, convert)), rows, epsg: to, encoding: encodingFor(data, rows) });
      return { files, cut, style, ...(layers.length > 1 && { name: `${own}${name}` }) };
    });
    return { sets, summary: `${getCrs(to).short}・${num(chosen.length)} 件` };
  },
};
