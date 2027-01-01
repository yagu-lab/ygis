/** ラスタ投影変換：DEM・陰影図・オルソ画像などの座標系（とメッシュの大きさ）を変えて、新しい GeoTIFF を作る */
import { warpedGrid } from '../analysis/resample.js';
import { stage } from '../core/background.js';
import { getCrs, isGeographic, zoneFor } from '../core/crs.js';
import { num, short } from '../core/format.js';
import { placeProblem } from './areas.js';
import { gridOf, isSmoothData, lookOf, madeText, makeRaster, outputOf, outsideOf, rasterItems, sizeProblem, sizeText } from './raster-job.js';

/** 変換先が分かる、名前のうしろの文字 */
export function tagOf(epsg) {
  const { kind, zone, datum } = getCrs(epsg);
  return kind === 'plane' ? `zone${zone}` : kind === 'utm' ? `utm${zone}` : datum.toLowerCase();
}

/** 変換元の座標系。chosen：「変換元の座標系」の欄の値（座標系の違うファイルをまとめて選んだときは null で、ファイルごとの情報を使う） */
export const fromOf = (layer, chosen) => chosen ?? layer.epsg;
const planOf = (raster, { from, to, cell }) => ({ ...warpedGrid(gridOf(raster), fromOf(raster, from), to, isGeographic(to) ? 0 : cell), epsg: to, ...outputOf(raster) });
/** はじめの変換先：地図の座標系。まだ決まっていなければ、データの場所に合う系 */
export function targetOf(layers, chosen, project) {
  const [first] = layers ?? [], from = first && fromOf(first, chosen);
  return project.epsg ?? (from && first.sourceExtent ? zoneFor(first.sourceExtent, from) : null);
}

export const warpRaster = {
  id: 'warpRaster', menu: 'raster', group: 'ラスタ管理', label: 'ラスタ投影変換', icon: 'warp', words: '再投影 座標系 CRS 系 平面直角 緯度経度 UTM ワープ メッシュ 解像度 リサンプリング オルソ gdalwarp',
  hint: 'ラスタの座標系やメッシュの大きさを変えて、新しい GeoTIFF を作ります',
  parameters: [
    { id: 'raster', type: 'source', label: '入力レイヤ', items: rasterItems(), file: 'rasters', mixed: true, info: ['入力レイヤ', 'DEM・DSM・陰影図などの数値のラスタと、空中写真・オルソ画像を変換できます。', '「ファイル…」で何枚もまとめて選ぶと、1枚ずつ変換します。'] },
    { id: 'from', type: 'crs', label: '変換元の座標系', of: 'raster', geographic: true, others: true },
    { id: 'to', type: 'crs', label: '変換先の座標系', geographic: true, others: true, value: ({ raster, from }, project) => targetOf(raster?.layers, from, project),
      info: ['変換先の座標系', '平面直角座標系に変換すると、地図に重ねられます。', 'JGD2000 と JGD2011 の間の、地震による地面の動き（場所により数 cm〜数 m）は補正しません。'] },
    { id: 'cell', type: 'number', label: 'セルの大きさ（m）', value: null, forgets: true, min: 0.01, max: 10000, blank: 0, choices: [0.5, 1, 2, 5, 10], unit: 'm', shown: ({ to }) => !isGeographic(to),
      example: ({ raster, from, to }) => (raster ? `自動（${short(planOf(raster.layers[0], { from, to, cell: 0 }).rx)} m）` : '自動'),
      info: ['セルの大きさ', '空欄にすると、元のメッシュと、ほぼ同じ大きさにします。', '座標系を変えずに、メッシュの大きさだけを変えることもできます。'] },
    { id: 'method', type: 'choice', label: '値の決め方', value: '', forgets: true, options: ({ raster }) => [['', `自動${raster ? `（${isSmoothData(raster.layers[0]) ? 'なめらかに補間' : '一番近いセルの値'}）` : ''}`], ['smooth', 'なめらかに補間（標高・写真）'], ['nearest', '一番近いセルの値（陰影図・区分図）']],
      info: ['値の決め方', 'なめらかに補間：まわりの4セルから、間の値を求めます（バイリニア）。', '一番近いセルの値：元の値を、そのまま使います（ニアレストネイバー）。'] },
    { id: 'name', type: 'name', label: ({ raster }) => (raster?.layers.length > 1 ? '名前のうしろに付ける文字' : '名前'), value: ({ raster, to }) => (raster ? `${raster.layers.length > 1 ? '' : raster.name}_${tagOf(to)}` : '') },
  ],
  note(values, project) {
    const outs = values.raster.layers.map((raster) => planOf(raster, values));
    return [`できあがり：${outs.length > 1 ? `${num(outs.length)} 枚（1枚目は ${sizeText(outs[0])}）` : sizeText(outs[0])}`, outsideOf(values.to, project)].filter(Boolean).join('\n');
  },
  check(values) {
    const { raster: { layers }, from, to, cell } = values;
    if (!cell && layers.every((raster) => fromOf(raster, from) === to)) return '変換元と変換先が、同じ座標系です。「変換先の座標系」か「セルの大きさ」を変えてください。';
    return layers.map((raster) => placeProblem(raster.sourceExtent ?? raster.extent, fromOf(raster, from)) || sizeProblem(planOf(raster, values), '「セルの大きさ」を大きくしてください。')).find(Boolean) ?? '';
  },
  isExport: ({ to }, project) => !!outsideOf(to, project),
  async run(values, progress) {
    const { raster: { layers }, from, method, name } = values, sets = [];
    let made = '';
    for (const [i, raster] of layers.entries()) {
      const out = planOf(raster, values), { file } = await makeRaster('warp', [raster], fromOf(raster, from), { out, isSmooth: method ? method === 'smooth' : isSmoothData(raster) }, stage(progress, i / layers.length, (i + 1) / layers.length));
      made = layers.length > 1 ? `${num(layers.length)} 枚` : madeText(file, out);
      sets.push({ files: { tif: file }, ...lookOf(raster), ...(layers.length > 1 && { name: `${raster.name}${name}` }) });
    }
    return { sets, summary: `${getCrs(values.to).short}・${made}` };
  },
};
