/** 読み込んだことのお知らせの、文と使えるボタンを作る（loader.js と companions.js で使う） */
import { getCrs } from '../core/crs.js';
import { num, short } from '../core/format.js';
import { boxesMeet } from '../core/geometry.js';
import { shareOf } from '../core/surface.js';
import { RASTER_KINDS } from '../layers/dem-layer.js';
import { GEOMETRY_NAMES } from '../layers/vector-layer.js';
import { notify } from '../ui/messages.js';
import { chooseLayerCrs } from './layer-crs.js';

export const NO_TABLE = '属性（.dbf）がないため、番号のフィールド「id」を付けました';
const sizeOf = ({ extent: [west, south, east, north] }) => `東西 ${num(east - west)} m × 南北 ${num(north - south)} m`;
/** 座標系の情報がなく、見当をつけたときの説明と、直すボタン */
export const assumed = (layer) => (layer.epsg === 4326 ? '座標系の情報がないため、緯度・経度とみなしました' : '座標系の情報がないため、地図と同じとみなしました');
export const recrs = (layer, loader) => ['座標系を選び直す…', () => chooseLayerCrs(layer, loader)];

/** 読み込んだものを、まとめて1枚で知らせる。news = newsOf の結果の一覧 */
export function announce(news) {
  if (!news.length) return;
  const isOne = news.length === 1, notes = [...new Set(news.flatMap((item) => item.notes))], kind = news.some(({ isWarning }) => isWarning) ? 'warning' : notes.length ? 'info' : 'success';
  const actions = isOne ? news[0].actions : news.flatMap(({ name, actions: list }) => list.map(([label, run]) => [`${name}：${label}`, run]));
  notify(kind, isOne ? '読み込みました' : `${news.length} 件のデータを読み込みました`, [...news.map(({ about }) => about), ...notes], actions);
}

/** ほかの DEM と重なっているときの、どちらを使うかの説明（重なっていなければ、空の文字） */
export function overlapNote(layer, { ground }) {
  const at = ground.indexOf(layer), others = at < 0 ? [] : ground.filter((dem) => dem !== layer && boxesMeet(dem.extent, layer.extent) && shareOf(dem, layer) > 0);
  if (!others.length) return '';
  const upper = others.find((dem) => ground.indexOf(dem) < at);
  return `DEM が重なる所では、上にある「${(upper ?? layer).name}」を、3D と計測に使います`;
}

function rasterNews(layer, loader) {
  const { project } = loader, { grid, kind, drawn } = layer, notes = [], actions = [];
  if (grid.step > 1) notes.push(`広いため、${grid.step}×${grid.step} セルの平均（${short(layer.rx)} m メッシュ）で計算・表示します`);
  else if (drawn.rx > layer.rx) notes.push(`広いため、${short(drawn.rx)} m メッシュで表示します（計測は、元の ${short(grid.rx)} m メッシュのまま）`);
  if (kind === 'dem') notes.push(overlapNote(layer, project));
  if (kind === 'dsm' && !project.hasDem) {
    notes.push('計測には、DEM が必要です（この DSM で代えることもできます）');
    actions.push(['DEM として使う', () => loader.setKind(layer, 'dem')]);
  }
  return { about: `${RASTER_KINDS[kind]}・${sizeOf(layer)}・${short(grid.rx)} m メッシュ`, notes: notes.filter(Boolean), actions, isWarning: grid.step > 1 };
}

function photoNews(layer, loader, job) {
  const { grid, data } = layer, notes = [], actions = [];
  if (grid.step > 1) notes.push(`広いため、1画素 ${short(data.rx)} m で表示します`);
  if (grid.gray) {
    notes.push('白黒の画像として読み込みました');
    actions.push(['数値のデータとして読み直す', () => loader.readAsHeight(layer, job)]);
  }
  return { about: `写真・図面・${sizeOf(layer)}・1画素 ${short(grid.rx)} m`, notes, actions };
}

function vectorNews(layer, loader, job, alone) {
  const { damage, notes: told, crsAssumed } = layer.data, notes = [damage, ...told].filter(Boolean), actions = [];
  if (alone && !job.parts.dbf) notes.push(NO_TABLE);
  if (crsAssumed) {
    notes.push(assumed(layer));
    actions.push(recrs(layer, loader));
  }
  if (alone && !job.source.files[0].handle) notes.push('属性と座標系も使うときは、.shp・.shx・.dbf・.prj をまとめて選んでください');
  return { about: `${GEOMETRY_NAMES[layer.geometry]} ${num(layer.features.length)} 件・${getCrs(layer.epsg).short}`, notes, actions, isWarning: !!damage || told.length > 0 };
}

/** 加えたレイヤの、お知らせの内容 { name, about（ひとことの説明）, notes（注意や使い方）, actions, isWarning }。alone：.shp に付属のファイルが足りないか */
export function newsOf(layer, loader, job, alone) {
  const { about, ...news } = { dem: rasterNews, photo: photoNews, vector: vectorNews }[layer.type](layer, loader, job, alone);
  return { name: layer.name, about: `${layer.name}：${about}`, ...news };
}
