/** ラスタ演算：ラスタどうしの値を、セルごとに式で計算して、新しいラスタを作る */
import { clipGrid } from '../analysis/resample.js';
import { getCrs, isSameFrame } from '../core/crs.js';
import { num, short } from '../core/format.js';
import { RASTER_KINDS } from '../layers/dem-layer.js';
import { placeProblem } from './areas.js';
import { crsOf, DIFFERENT, frameOf, gridOf, isNumbers, isSmoothData, madeText, makeRaster, NUMBERS, outsideOf, rasterItems, sizeProblem, sizeText, unknownCrs } from './raster-job.js';

const AUTO = -1, SNUG = 0.01;
/** その種類のラスタの、式に書く名前（なければ、種類の名前のまま） */
const named = (rasters, ...kinds) => `"${kinds.map((kind) => rasters.find(({ layer }) => layer.kind === kind)?.name).find(Boolean) ?? kinds[0].toUpperCase()}"`;
/** ひな型：式と、結果の種類（関数なら、式で使うラスタから決める） */
const PATTERNS = {
  dcm: { label: 'DCM（樹冠高）＝ DSM − DEM', formula: (rasters) => `max(${named(rasters, 'dsm')} - ${named(rasters, 'dem')}, 0)`, name: () => 'DCM' },
  raise: { label: '標高のかさ上げ・かさ下げ', formula: (rasters) => `${named(rasters, 'dem', 'dsm')} + 1`, name: (first) => `${first}_かさ上げ` },
  pick: { label: '条件に合う所だけを抜き出す', formula: (rasters) => { const name = named(rasters, 'slope', 'dcm', 'dem', 'dsm'); return `if(${name} >= 30, ${name}, null)`; }, name: (first) => `${first}_抜き出し` },
  free: { label: '自由に書く', formula: () => '', name: (first) => `${first}_演算` },
};

/** 結果の種類の見当：DSM と DEM からは DCM、1枚だけのかさ上げと抜き出しは、もとと同じ。ほかは OTHER */
function kindOf({ pattern, formula: { layers } }) {
  const kinds = layers.map(({ kind }) => kind);
  if (layers.length === 2 && kinds.includes('dsm') && kinds.includes('dem')) return 'dcm';
  return (layers.length === 1 && pattern !== 'free' && kinds[0]) || 'other';
}

const finest = (layers) => layers.reduce((best, layer) => (layer.grid.rx < best.grid.rx ? layer : best), layers[0]);
const baseOf = ({ formula: { layers }, base }) => layers[base] ?? finest(layers);
/** 出力の升目（重なる所だけ。なければ null） */
function planOf(values) {
  const { formula, epsg } = values, frames = formula.layers.map(frameOf), shared = frames.reduce((a, b) => [Math.max(a[0], b[0]), Math.max(a[1], b[1]), Math.min(a[2], b[2]), Math.min(a[3], b[3])]);
  const grid = shared[0] < shared[2] && shared[1] < shared[3] ? clipGrid(gridOf(baseOf(values)), shared) : null;
  return grid && { ...grid, epsg: crsOf(formula, epsg), ...NUMBERS };
}
/** 升目が、基準とそろっていないラスタ */
function shiftedOf(values) {
  const base = gridOf(baseOf(values)), isOff = (steps) => Math.abs(steps - Math.round(steps)) > SNUG;
  return values.formula.layers.filter((layer) => { const own = gridOf(layer); return Math.abs(own.rx / base.rx - 1) > 1e-6 || isOff((own.x0 - base.x0) / base.rx) || isOff((own.y0 - base.y0) / base.ry); });
}

export const calculate = {
  id: 'calculate', menu: 'raster', isTop: true, group: 'ラスタ解析', label: 'ラスタ演算', icon: 'calculate', words: 'ラスタ計算機 式 引き算 差分 DCM CHM 樹冠高 樹高 かさ上げ 条件 raster calculator map algebra',
  hint: 'DSM − DEM で樹冠高（DCM）を求めるなど、ラスタの値を式で計算して、新しいラスタを作ります',
  parameters: [
    { id: 'pattern', type: 'choice', label: 'ひな型', value: 'dcm', forgets: true, options: () => Object.entries(PATTERNS).map(([key, { label }]) => [key, label]) },
    { id: 'formula', type: 'formula', label: '式', items: rasterItems((layer) => isNumbers(layer)), file: 'rasters', key: ({ pattern }) => pattern, start: ({ pattern }, rasters) => PATTERNS[pattern].formula(rasters),
      info: ['式の書き方', 'ラスタの名前を " " で囲んで書きます。名前や記号のボタンを押すと、カーソルの所に入ります。', 'if(条件, 合うときの値, 合わないときの値)。値に null と書くと、そこは「データなし」になります。例：if("DCM" >= 20, 1, 0)',
        'min・max は、いくつかの値のうちの、小さい方・大きい方です。and・or・round・abs・sqrt なども使えます。', '計算するのは、使うラスタがすべて重なる所だけです。どれかに「データなし」がある所と、0 で割った所は、「データなし」になります。'] },
    unknownCrs('formula'),
    { id: 'base', type: 'choice', label: 'マス目の基準', value: AUTO, forgets: true, shown: ({ formula }) => formula.layers.length > 1,
      options: ({ formula: { layers, names } }) => [[AUTO, `自動（一番細かいラスタ${layers.length ? `：${names[layers.indexOf(finest(layers))]}` : ''}）`], ...layers.map((layer, i) => [i, `${names[i]}（${short(layer.grid.rx)} m）`])],
      info: ['マス目の基準', '結果のラスタの、セルの大きさと位置を、どのラスタに合わせるかを決めます。', 'マス目がそろっているラスタは、値をそのまま使います。ずれているラスタは、まわりのセルからなめらかに補間して合わせます。'] },
    { id: 'kind', type: 'choice', label: '結果の種類', value: '', forgets: true, options: (values) => [['', `自動（${RASTER_KINDS[kindOf(values)]}）`], ...Object.entries(RASTER_KINDS)] },
    { id: 'name', type: 'name', label: '名前', value: ({ pattern, formula: { names } }) => (names.length ? PATTERNS[pattern].name(names[0]) : '') },
  ],
  note(values, project) {
    const out = planOf(values), shifted = out ? shiftedOf(values) : [];
    return out ? [`できあがり：${sizeText(out)}`, shifted.length && `マス目を補間して合わせるラスタ：${shifted.map(({ name }) => name).join('、')}`, outsideOf(out.epsg, project)].filter(Boolean).join('\n') : '';
  },
  check(values) {
    const { formula: { layers }, epsg } = values, own = crsOf({ layers }, epsg), out = planOf(values);
    if (!layers.every(isNumbers)) return '写真・図面の画像は、計算に使えません。';
    const odd = layers.find((layer) => layer.epsg && !isSameFrame(layer.epsg, own));
    if (odd) return `「${odd.name}」（${getCrs(odd.epsg).short}）は、「${layers.find((layer) => layer.epsg).name}」（${getCrs(own).short}）と、${DIFFERENT}`;
    return placeProblem(frameOf(layers[0]), own) || (out ? sizeProblem(out, '必要な範囲を、先に「マスクで抽出」で切り抜いてください。') : '使うラスタに、重なる所がありません。');
  },
  isExport: ({ formula, epsg }, project) => formula.layers.length > 0 && !!outsideOf(crsOf(formula, epsg), project),
  async run(values, progress) {
    const { formula: { text, layers, names }, kind } = values, out = planOf(values), { file, lost } = await makeRaster('calculate', layers, out.epsg, { out, formula: text, names, smooths: layers.map(isSmoothData) }, progress);
    return { sets: [{ files: { tif: file }, kind: kind || kindOf(values) }], summary: madeText(file, out), warning: lost && ['値の小さすぎるセルがあります', `答えが −9000 より小さい ${num(lost)} セルを、「データなし」にしました。式を確かめてください。`] };
  },
};
