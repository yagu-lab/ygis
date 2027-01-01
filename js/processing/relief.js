/** 陰影図と傾斜：DEM・DSM から、まわり3×3セルの傾き（QGIS と同じ Horn の方法）を求めて、新しいラスタを作る */
import { hasHeights } from '../layers/dem-layer.js';
import { paletteClasses } from '../map/color-ramps.js';
import { crsOf, degreeProblem, gridOf, isNumbers, madeText, makeRaster, NUMBERS, outsideOf, rasterItems, SHADES, sizeProblem, sizeText, unknownCrs } from './raster-job.js';

const PERCENT_LIMITS = [27, 47, 70, 100];                    // 傾斜の色分け（15・25・35・45 度）を、％に直したもの
const PARTED = 'DEM が図郭ごとに分かれているときは、先に「新規ラスタモザイク」で1枚に結合してから作ると、つなぎ目がきれいになります。';

const planOf = ({ dem: { layers: [raster] }, epsg }, form) => ({ ...gridOf(raster), epsg: crsOf({ layers: [raster] }, epsg), ...form });

/** 陰影図と傾斜の、共通の部分。form：出力の型 */
const relief = (form, { parameters, info, ...tool }) => ({
  menu: 'raster', group: 'ラスタ解析',
  parameters: [
    { id: 'dem', type: 'source', label: '入力レイヤ（DEM）', items: rasterItems(hasHeights, ['dem', 'dsm']), file: 'rasters', one: true, info: ['入力レイヤ', ...info, PARTED] },
    unknownCrs('dem'), ...parameters,
  ],
  note(values, project) { const out = planOf(values, form); return [`できあがり：${sizeText(out)}`, outsideOf(out.epsg, project)].filter(Boolean).join('\n'); },
  check(values) {
    const out = planOf(values, form);
    return isNumbers(values.dem.layers[0]) ? degreeProblem(out.epsg) || sizeProblem(out, '必要な範囲を、先に「マスクで抽出」で切り抜いてください。') : '写真・図面の画像からは作れません。DEM か DSM を選んでください。';
  },
  isExport: ({ dem, epsg }, project) => !!dem && !!outsideOf(crsOf(dem, epsg), project),
  ...tool,
});

export const hillshade = relief(SHADES, {
  id: 'hillshade', label: '陰影図（shade）', icon: 'hillshade', words: 'ヒルシェード hillshade 起伏 レリーフ 影 gdaldem',
  hint: '光を当てたときの影で地形の起伏を見せる、白黒の画像（GeoTIFF）を作ります', info: ['DEM からは地面の、DSM からは木や建物も含めた表面の陰影図ができます。'],
  parameters: [
    { id: 'azimuth', type: 'number', label: '光の方位（°）', value: 315, min: 0, max: 360, choices: [315, 0, 45, 270], unit: '°', info: ['光の方位', '光の来る方角を、北から時計回りの角度で決めます。315 は北西です。'] },
    { id: 'altitude', type: 'number', label: '光の高さ（°）', value: 45, min: 1, max: 90, choices: [30, 45, 60], unit: '°', info: ['光の高さ', '地平線からの角度です。低くすると、影が濃くなります。'] },
    { id: 'stretch', type: 'number', label: '高さの強調（倍）', value: 1, min: 0.1, max: 20, choices: [1, 1.5, 2, 3], unit: '倍', info: ['高さの強調', '大きくすると、ゆるい起伏も、はっきり見えます。'] },
    { id: 'name', type: 'name', label: '名前', value: ({ dem }) => (dem ? `${dem.name}_shade` : '') },
  ],
  async run(values, progress) {
    const { dem: { layers }, azimuth, altitude, stretch } = values, out = planOf(values, SHADES), { file } = await makeRaster('shade', layers, out.epsg, { out, azimuth, altitude, stretch }, progress);
    return { sets: [{ files: { tif: file }, kind: 'other' }], summary: madeText(file, out) };
  },
});

export const slope = relief(NUMBERS, {
  id: 'slope', label: '傾斜（slope）', icon: 'slope', words: 'スロープ 斜度 勾配 傾斜区分図 gdaldem',
  hint: '斜面の傾きを計算して、傾斜で色分けしたラスタ（GeoTIFF）を作ります', info: ['となりのセルとの高さの差から、傾きを求めます。森林や地面の傾斜を見るときは、DSM ではなく DEM を選びます。'],
  parameters: [
    { id: 'percent', type: 'choice', label: '傾きの表し方', value: false, options: () => [[false, '度（°）'], [true, 'パーセント（％）']], info: ['傾きの表し方', '45° が 100 ％です。', '初めの色分けの境界は、15・25・35・45°（％では 27・47・70・100 ％）です。「プロパティ」パネルで変えられます。'] },
    { id: 'name', type: 'name', label: '名前', value: ({ dem, percent }) => (dem ? `${dem.name}_slope${percent ? 'pct' : ''}` : '') },
  ],
  async run(values, progress) {
    const { dem: { layers }, percent } = values, out = planOf(values, NUMBERS), { file } = await makeRaster('slope', layers, out.epsg, { out, isPercent: percent }, progress);
    return { sets: [{ files: { tif: file }, kind: 'slope', ...(percent && { style: { unit: '%', classes: { ...paletteClasses('slope'), limits: PERCENT_LIMITS } } }) }], summary: madeText(file, out) };
  },
});
