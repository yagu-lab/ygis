/** マスクで抽出：ラスタを、面（ポリゴン）の形に切り抜く */
import { clipGrid } from '../analysis/resample.js';
import { transformer } from '../core/crs.js';
import { growBox } from '../core/geometry.js';
import { areaProblem, epsgOf, placeProblem, polygonItems } from './areas.js';
import { crsOf, frameOf, gridOf, lookOf, madeText, makeRaster, outputOf, outsideOf, rasterItems, sizeProblem, sizeText, unknownCrs } from './raster-job.js';

const kept = new WeakMap();                      // 地物の一覧 → 前に変換した結果
/** 面の地物を、座標系 to の輪の一覧 [[外周, 穴…]…] にする → { areas, box（囲む範囲） } */
function areasOf({ layers: [layer], features }, to) {
  const from = epsgOf(layer, to), key = `${from}>${to}`;
  if (kept.get(features)?.key !== key) {
    const convert = transformer(from, to), areas = features.flatMap(({ source }) => source ?? []).map((rings) => rings.map((ring) => ring.map(convert)));
    kept.set(features, { key, value: { areas, box: areas.length ? growBox(areas.flatMap(([outer]) => outer)) : null } });
  }
  return kept.get(features).value;
}

/** → { areas, out（出力の升目と型。重ならなければ null） }。内側を残すときは、面のある範囲だけの大きさにする */
function planOf({ raster: { layers: [raster] }, epsg: chosen, mask, isInside }) {
  const epsg = crsOf({ layers: [raster] }, chosen), { areas, box } = areasOf(mask, epsg), whole = gridOf(raster), part = box && clipGrid(whole, box), grid = part && (isInside ? part : whole);
  return { areas, out: grid && { ...grid, epsg, ...outputOf(raster) } };
}

export const mask = {
  id: 'mask', menu: 'raster', group: 'ラスタ管理', label: 'マスクで抽出', icon: 'mask', words: 'クリップ 切り抜き 切り取り ポリゴン マスクレイヤ extract by mask clip gdalwarp',
  hint: 'DEM やオルソ画像などを、面の形に切り抜きます',
  parameters: [
    { id: 'raster', type: 'source', label: '入力レイヤ', items: rasterItems(), file: 'rasters', one: true, info: ['入力レイヤ', 'DEM・DSM・陰影図などの数値のラスタと、空中写真・オルソ画像を切り抜けます。'] },
    unknownCrs('raster'),
    { id: 'mask', type: 'source', label: '切り抜く形（面）', items: polygonItems, file: 'areas', info: ['切り抜く形', '小班や事業区域などの面です。面がいくつもあれば、すべての面の内側を残します。', '先に「地物を選択」で面を選んでおくと、その面だけで切り抜けます。', 'セルの真ん中が、面の中に入るかどうかで決めます（QGIS と同じ）。'] },
    { id: 'isInside', type: 'choice', label: '残す所', value: true, forgets: true, options: () => [[true, '面の内側を残す'], [false, '面の外側を残す']], info: ['残す所', '残さない所は、数値のラスタでは「データなし」に、写真では透明になります。'] },
    { id: 'name', type: 'name', label: '名前', value: ({ raster }) => (raster ? `${raster.name}_msk` : '') },
  ],
  note(values, project) {
    const { out } = planOf(values);
    return out ? [`できあがり：${sizeText(out)}`, outsideOf(out.epsg, project)].filter(Boolean).join('\n') : '';
  },
  check(values) {
    const { raster: { layers: [raster] }, epsg, mask: { layers: [layer] } } = values, { out } = planOf(values);
    return areaProblem(layer) || placeProblem(frameOf(raster), crsOf(values.raster, epsg)) || (out ? sizeProblem(out, '面を小さくしてください。') : '「入力レイヤ」と「切り抜く形」が、重なっていません。');
  },
  isExport: ({ raster, epsg }, project) => !!raster && !!outsideOf(crsOf(raster, epsg), project),
  async run(values, progress) {
    const { raster: { layers }, isInside } = values, { areas, out } = planOf(values), { file } = await makeRaster('mask', layers, out.epsg, { out, areas, isInside }, progress);
    return { sets: [{ files: { tif: file }, ...lookOf(layers[0]) }], summary: madeText(file, out) };
  },
};
