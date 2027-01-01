/** ラスタから新しいラスタを作るツールの、共通の部品：入力の選び方、出力の型と大きさ、裏側（analysis/raster-maker.js）への頼み方 */
import { boxOf } from '../analysis/resample.js';
import { ask } from '../core/background.js';
import { getCrs, isGeographic, isPlane, refusal } from '../core/crs.js';
import { bytes, num } from '../core/format.js';
import { Problem } from '../core/problem.js';
import { baseName, originOf } from '../io/open-files.js';
import { kindByName } from '../layers/dem-layer.js';
import { RasterFile } from '../layers/raster-file.js';

const MOST_CELLS = 4e8;                          // 出力のセルの数の上限（YGIS が、間引かずに計算に使える大きさ。0.5 m メッシュで約 1万 ha）
const MOST_BYTES = 4e9;                          // 出力の大きさの上限（TIFF の決まり）
const NUMBERS = { type: 'Float32', noData: -9999, bands: 1 }, SHADES = { type: 'Byte', noData: 0, bands: 1 }, COLORS = { type: 'Byte', noData: null, bands: 4 };       // 出力の型：標高など、陰影図、写真（赤・緑・青・不透明度）
const SHADE_NAMES = /shade|陰影|起伏/i;
const QUANTITIES = ['dem', 'dsm', 'dcm', 'slope'];         // 値の間を補間してよい種類
const WARP_FIRST = '先に「ラスタ投影変換」で、平面直角座標系に変換してください。';

const makerOf = () => new Worker(new URL('../analysis/raster-maker.js', import.meta.url), { type: 'module' });
const bytesOf = ({ w, h, type, bands }) => w * h * bands * (type === 'Byte' ? 1 : 4);

// ---- 入力 ----

/** 写真ではなく、数値のラスタか */
export const isNumbers = ({ type, grid }) => type === 'dem' || (type === 'file' && !grid.photo);
/** 選べるラスタの一覧（js/ui/tool-dialog.js の 'source' などの items）。同じデータの複製は、1つだけ。accepts(レイヤ)：使えるものか、kinds：種類で並べるときの順 */
export const rasterItems = (accepts = () => true, kinds = []) => ({ layers }) => layers.filter((layer) => ['dem', 'photo'].includes(layer.type) && accepts(layer)).filter((layer, i, all) => all.findIndex(({ origin }) => origin === layer.origin) === i)
  .sort((a, b) => kinds.indexOf(a.kind) - kinds.indexOf(b.kind)).map((layer) => ({ name: layer.name, layers: [layer] }));

/** ラスタの升目 { x0, y0, rx, ry, w, h }（画面用に縮めていない、元ファイルのもの） */
export const gridOf = ({ type, data, x0, y0, grid }) => ({ ...(type === 'photo' ? { x0: data.x0, y0: data.y0 } : { x0, y0 }), rx: grid.rx, ry: grid.ry, w: grid.width, h: grid.height });

/** 選ばれたラスタのファイルを調べる（値は、まだ読まない） → RasterFile の一覧。jobs：open-files.js の sortOut の結果 */
export async function lookInto(jobs, progress) {
  const names = jobs.map(({ file }) => file.name), origins = await Promise.all(jobs.map(originOf));
  const found = await ask(makerOf(), { task: 'look', files: origins.map((origin, i) => ({ ...origin, asHeight: !!kindByName(baseName(names[i])), name: names[i] })) }, progress);
  return found.map((result, i) => {
    if (result.crs.other) throw new Problem(`${names[i]}：${refusal(result.crs, 'QGIS などで、平面直角座標系に変換してください。')}`);
    return new RasterFile(baseName(names[i]), result, jobs[i].source, origins[i]);
  });
}

/** 計算に渡す形。値の表が、元のままメモリにあれば、それを使う（なければ、元ファイルから読む） */
function inputOf(raster, epsg, isColor) {
  const { type, grid, origin } = raster, isKept = type === 'dem' && grid.step === 1, isPhoto = isColor && !!grid.photo;
  return { ...gridOf(raster), epsg, isPhoto, empty: outputOf(raster, isColor) === SHADES ? 0 : null, ...(isKept ? {} : origin) };
}

/**
 * ラスタを作る → raster-maker.js の結果 { file, count, … }。rasters：もとのラスタの一覧、epsg：その座標系、
 * order = { out（出力の升目 { x0, y0, rx, ry, w, h, epsg } と型）, ほかは仕事ごとの設定 }、isColor：写真を、色のまま扱うか（false なら、白黒の濃さの数値とみなす）
 */
export function makeRaster(task, rasters, epsg, order, progress, isColor = true) {
  return ask(makerOf(), { task, inputs: rasters.map((raster) => inputOf(raster, epsg, isColor)), ...order }, progress,
    { answer: ({ index, top, bottom }) => { const { data, w } = rasters[index]; return data.slice(top * w, bottom * w); } });
}

// ---- 出力 ----

/** 出力の型：写真は色のまま（外側は透明）、Byte の陰影図などは Byte のまま、そのほかの数値は Float32 */
export function outputOf({ name, grid: { photo, type, noData } }, isColor = true) {
  if (photo && isColor) return COLORS;
  if (type !== 'UInt8') return NUMBERS;
  return noData !== null ? { ...SHADES, noData } : SHADE_NAMES.test(name) ? SHADES : NUMBERS;          // 「値なし」の印が分からない区分図などは、0 も値として残せる型にする
}
export { NUMBERS, SHADES };

/** 値の間を、なめらかに補間してよいデータか（区分図・色の番号の画像・陰影図は、混ぜると別の意味の値になる） */
export const isSmoothData = ({ name, kind, grid: { photo, type, bands, gray } }) => (photo ? bands > 1 || gray : type.startsWith('Float') || QUANTITIES.includes(kind ?? kindByName(name)));

/** もとのレイヤの種類と見た目を、結果のレイヤに引き継ぐためのもの（run-tool.js の sets） */
export const lookOf = ({ type, kind, style }) => (type === 'dem' ? { kind, style: { ...style, stands: false } } : type === 'file' && kind ? { kind } : {});

/** 結果をレイヤに加えられない理由（加えられるなら空）：緯度・経度や UTM のラスタと、いまのラスタと系の違うものは、地図に重ねられない */
export function outsideOf(epsg, project) {
  if (!isPlane(epsg)) return `${getCrs(epsg).name}のラスタは地図に重ねられないので、書き出すだけになります。`;
  return project.hasRaster && project.crs.zone !== getCrs(epsg).zone ? `地図（第${project.crs.zone}系）と系が違うので、書き出すだけになります。` : '';
}

/** できあがる大きさの見込み */
export const sizeText = (out) => `${num(out.w)} × ${num(out.h)} セル・圧縮型（圧縮前：${bytes(bytesOf(out))}）`;
/** 大きすぎるときの、理由（よければ空）。advice：小さくする方法 */
export function sizeProblem(out, advice) {
  const count = out.w * out.h;
  return (out.bands === 1 && count > MOST_CELLS) || bytesOf(out) > MOST_BYTES ? `できあがりが広すぎます（約 ${num(count / 1e8, 1)} 億セル）。${advice}` : '';
}
/** 終わったあとのお知らせに添える、できたものの大きさ */
export const madeText = (file, { w, h }) => `${num(w)} × ${num(h)} セル・${bytes(file.size)}`;

// ---- 設定の小窓の部品 ----

/** 座標系の情報がないファイルのときだけ出す、座標系の欄。of：ラスタの欄の id */
export const unknownCrs = (of) => ({ id: 'epsg', type: 'crs', label: '座標系', of, geographic: true, others: true, shown: ({ [of]: chosen }) => !!chosen?.layers.length && !chosen.layers.some(({ epsg }) => epsg) });
/** 使う座標系：ファイルの情報か、選んでもらったもの（unknownCrs） */
export const crsOf = ({ layers }, chosen) => layers.find(({ epsg }) => epsg)?.epsg ?? chosen;

/** 傾きを計算できない（度の升目の）ときの理由 */
export const degreeProblem = (epsg) => (isGeographic(epsg) ? `緯度・経度のラスタでは、傾きを計算できません。${WARP_FIRST}` : '');
/** ラスタどうしの座標系が違うときの、直し方 */
export const DIFFERENT = `座標系が違います。${WARP_FIRST}`;
/** ラスタのある範囲（元ファイルの升目での） */
export const frameOf = (raster) => boxOf(gridOf(raster));
