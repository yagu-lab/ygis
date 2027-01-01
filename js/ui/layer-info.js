/** レイヤの詳しい情報：「プロパティ」パネルの「情報」と、レイヤプロパティの画面に出すもの。どれも [[見出し, [[名前, 値]…]]…] の形 */
import { getCrs } from '../core/crs.js';
import { bytes, num, short, unitAfter } from '../core/format.js';
import { NODATA } from '../io/dem-format.js';
import { folders } from '../io/folders.js';
import { extension } from '../io/open-files.js';
import { RASTER_KINDS } from '../layers/dem-layer.js';
import { GEOMETRY_NAMES } from '../layers/vector-layer.js';
import { FIELD_TYPES } from './field-input.js';

const ENCODINGS = { 'utf-8': 'UTF-8', shift_jis: 'Shift_JIS', 'euc-jp': 'EUC-JP', 'utf-16': 'UTF-16' };
const EXTRAS = { Z: '（Z 値付き）', M: '（M 値付き）' };
const CRS_KINDS = { plane: '投影座標系（横メルカトル図法）', utm: '投影座標系（UTM 図法）', geographic: '地理座標系（緯度・経度）', mercator: '投影座標系（メルカトル図法）' };
const STORAGE = { shp: 'ESRI Shapefile', geojson: 'GeoJSON', json: 'GeoJSON', kml: 'KML', kmz: 'KMZ', csv: 'CSV', tsv: 'CSV（タブ区切り）', txt: 'CSV（テキスト）', tif: 'GeoTIFF', tiff: 'GeoTIFF' };

/** 種類ごとの情報 */
export function layerInfo(layer, project) {
  const sections = { dem: rasterInfo, photo: photoInfo, vector: vectorInfo, table: tableInfo, tile: tileInfo, flow: flowInfo }[layer.type](layer, project);
  if (layer.credit) sections[0][1].push(['出典', layer.credit]);
  const twins = layer.data ? project.layers.filter((l) => l !== layer && l.data === layer.data) : [];
  if (twins.length) sections[0][1].push(['同じデータのレイヤ', `${twins.map((l) => l.name).join('、')}（複製したもの）`]);
  return sections;
}

/** 元のファイルの場所。登録したフォルダの中にあれば「フォルダ / … / ファイル」、なければ null（ブラウザは、それ以上の場所を教えない） */
export async function filePath({ source }) {
  const handle = source?.files[0]?.handle, found = handle && await folders.locate(handle);
  return found && [found.root.name, ...found.path].join(' / ');
}

function fileRows({ source }) {
  const { files: [main, ...others], entry } = source, all = [main, ...others].filter((f) => f.size);
  return [
    ['ファイル', `${main.name}${entry ? ` の中の ${entry}` : ''}`],
    ...(others.length ? [['補助ファイル', others.map((f) => f.name).join('、')]] : []),
    ['合計サイズ', bytes(all.reduce((sum, f) => sum + f.size, 0))],
    ...(main.lastModified ? [['最終更新', new Date(main.lastModified).toLocaleString('ja-JP')]] : []),
    ['保存の形式', STORAGE[extension(entry ?? main.name)] ?? extension(main.name)],
  ];
}

const extentRows = ([west, south, east, north]) => [['東の座標（X）', `${num(west, 2)} 〜 ${num(east, 2)}`], ['北の座標（Y）', `${num(south, 2)} 〜 ${num(north, 2)}`]];
const sizeRows = ([west, south, east, north]) => [['大きさ', `東西 ${num(east - west, 1)} × 南北 ${num(north - south, 1)} m`], ...extentRows([west, south, east, north])];

function crsSection(epsg, assumed = false) {
  const crs = getCrs(epsg);
  return ['座標参照系（CRS）', [
    ['名前', `EPSG:${crs.epsg} — ${crs.name}`], ...(assumed ? [['注意', 'YGIS が仮に決めた座標系']] : []),
    ['単位', crs.kind === 'geographic' ? '度' : 'メートル'], ['種類', CRS_KINDS[crs.kind]], ['測地系', crs.datum],
    ...(crs.area ? [['適用区域', crs.area]] : []),
  ]];
}

function rasterInfo(layer) {
  const { stats, grid, rx, ry, drawn, extent, kind } = layer;
  const value = { dem: '標高', dsm: '標高（木や建物の上）', dcm: '木の高さ', slope: '傾斜', other: '値' }[kind], unit = unitAfter(layer.style.unit);
  return [
    ['一般情報', [['名前', layer.name], ...fileRows(layer)]],
    ['プロバイダからの情報', [
      ['種類', RASTER_KINDS[kind]], ['メッシュ', `${short(grid.rx)} × ${short(grid.ry)} m`], ['セルの数', `${num(grid.width)} × ${num(grid.height)}（${grid.type}）`],
      ...(grid.step > 1 ? [['間引き', `${grid.step}×${grid.step} セルの平均（${short(rx)} m メッシュ）で計算・表示`]] : []),
      ...(drawn.rx > rx ? [['画面の表示', `${short(drawn.rx)} m メッシュで表示（計測は、元の ${short(rx)} m メッシュ）`]] : []),
      ...sizeRows(extent),
      [value, `${num(stats.min, 2)} 〜 ${num(stats.max, 2)}${unit}（平均 ${num(stats.mean, 2)}${unit}）`], ['面積（水平）', `${num(stats.count * rx * ry / 1e4, 2)} ha（値のある所）`],
      ['値のないセル', stats.count < layer.w * layer.h ? `${num(layer.w * layer.h - stats.count)} セル（内部値 ${NODATA}）` : 'なし'],
    ]],
    crsSection(layer.epsg),
  ];
}

function photoInfo(layer) {
  const { grid, extent } = layer;
  return [
    ['一般情報', [['名前', layer.name], ...fileRows(layer)]],
    ['プロバイダからの情報', [
      ['種類', `${RASTER_KINDS.other}：写真・図面の画像`], ['1画素の大きさ', `${short(grid.rx)} × ${short(grid.ry)} m`], ['画素の数', `${num(grid.width)} × ${num(grid.height)}（${grid.type}・${grid.bands} バンド）`],
      ...(grid.step > 1 ? [['間引き', `1画素 ${short(layer.data.rx)} m で表示`]] : []),
      ...sizeRows(extent),
    ]],
    crsSection(layer.epsg),
  ];
}

function vectorInfo(layer) {
  const { features, fields, extent, data: { encoding, extra, crsAssumed } } = layer, empty = features.filter((f) => !f.shape).length;
  return [
    ['一般情報', [['名前', layer.name], ...fileRows(layer)]],
    ['プロバイダからの情報', [
      ...(encoding ? [['文字コード', ENCODINGS[encoding]]] : []), ['ジオメトリ', `${GEOMETRY_NAMES[layer.geometry]}${EXTRAS[extra] ?? ''}`],
      ['地物の数', `${num(features.length)}${empty ? `（うち図形なし ${num(empty)}）` : ''}`], ...(extent ? extentRows(extent) : []),
      ['フィールド', fields.map((f) => f.name).join('、') || 'なし'],
    ]],
    crsSection(layer.epsg, crsAssumed),
  ];
}

const tableInfo = (layer) => [
  ['一般情報', [['名前', layer.name], ...fileRows(layer)]],
  ['プロバイダからの情報', [['種類', '表（座標なし）'], ['文字コード', ENCODINGS[layer.data.encoding]], ['行の数', num(layer.features.length)], ['フィールド', layer.fields.map((f) => f.name).join('、')]]],
];

const tileInfo = (layer) => [
  ['一般情報', [['名前', layer.name], ...(layer.trouble ? [['⚠ 状態', layer.trouble]] : [])]],
  ['プロバイダからの情報', [['種類', 'XYZ タイル（背景図）'], ['URL', layer.url], ['ズームレベル', `${layer.min} 〜 ${layer.max}`]]],
  crsSection(3857),
];

function flowInfo({ name, grounds, within, field, trouble }, { layers }) {
  const nameOf = (uid) => layers.find((layer) => layer.uid === uid)?.name;
  return [
    ['一般情報', [['名前', name], ['種類', '水の流れ（画面だけの表示）'], ...(trouble ? [['⚠ 状態', trouble]] : [])]],
    ['元のデータ', [['DEM', grounds.map((uid) => nameOf(uid) ?? '（見つかりません）').join('、')], ['解析範囲', nameOf(within?.uid) ? `${nameOf(within.uid)}${within.picks ? `（${num(within.picks.length)} 件の地物）` : ''}` : 'DEM 全体'], ...(field ? [['計算の細かさ', `${short(field.rx)} × ${short(field.ry)} m`]] : [])]],
  ];
}

/** フィールドの一覧 → [[番号, 名前, 型, 長さ, 小数のけた]] */
export const fieldRows = ({ fields }) => fields.map(({ name, type, length, decimals }, i) => {
  const kind = type === 'C' || type === 'M' ? 'text' : type === 'D' ? 'date' : type === 'L' ? 'bool' : type === 'I' || (type === 'N' && !decimals && length > 0) ? 'integer' : 'real';
  return [i + 1, name, FIELD_TYPES[kind].label, length || '', decimals || ''];
});
