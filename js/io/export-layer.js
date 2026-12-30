/** ベクタレイヤを書き出す中身を作る（シェイプファイル一式・GeoJSON）。希望により、DEM から計算した地形の値を属性に加える */
import { measureShape, TERRAIN_FIELDS } from '../analysis/measure.js';
import { prjText, transformer } from '../core/crs.js';
import { mapPoints } from '../core/geometry.js';
import { inTurns } from '../core/turns.js';
import { writeDbf } from './dbf.js';
import { writeGeoJson } from './geojson.js';
import { writeTarget } from './save-file.js';
import { writeShp } from './shapefile.js';
import { zip } from './zip.js';

/** 地形の値を計算し、属性のフィールドと値に書き加える（同じ名前のフィールドがあれば上書きする） */
async function addTerrain(layer, surface, span, progress) {
  const extra = TERRAIN_FIELDS[layer.geometry];
  const fields = [...layer.fields], columns = extra.map(([name, , decimals]) => {
    const field = { name, type: 'N', length: 0, decimals }, at = fields.findIndex((f) => f.name.toUpperCase() === name);
    if (at < 0) return fields.push(field) - 1;
    fields[at] = field;
    return at;
  });
  const rows = [];
  let partial = 0;
  await inTurns(layer.features, ({ shape, values }) => {
    const row = fields.map((_, k) => values[k] ?? null), result = shape && measureShape(layer.geometry, shape, surface, span);
    extra.forEach(([, , , read], k) => { row[columns[k]] = (result && read(result)) ?? null; });
    if (result?.missing > 0.001 || result?.elevation === null) partial++;
    rows.push(row);
  }, progress, '地形の値を計算しています');
  return { fields, rows, partial };
}

/**
 * シェイプファイル一式の中身を作る。shapes（図形）は epsg の座標、rows は属性の値の並び
 * → { files: { shp, shx, dbf, prj, cpg }（バイト列）, renamed: [[元のフィールド名, 短くした名前]], cut: [終わりを切った文字のあるフィールド] }
 */
export function shapefileSet({ geometry, fields, shapes, rows, epsg, encoding }) {
  const { shp, shx } = writeShp(geometry, shapes), { bytes: dbf, renamed, cut } = writeDbf(fields, rows, encoding);
  const text = (value) => new TextEncoder().encode(value);
  // 「MS932」は Windows の Shift_JIS のこと。「SJIS」と書くと、QGIS で「髙」「﨑」などが読めない
  return { files: { shp, shx, dbf, prj: text(prjText(epsg)), cpg: text(encoding === 'utf-8' ? 'UTF-8' : 'MS932') }, renamed, cut };
}

/** ベクタ1つ分を、ファイルの中身にする。format：'shp' か 'geojson'、ほかは shapefileSet と同じ → { files, renamed, cut } */
export const encodeLayer = ({ name, format, ...set }) => (format === 'geojson'
  ? { files: { geojson: writeGeoJson({ name, ...set, features: set.shapes.map((shape, i) => ({ shape, values: set.rows[i] })) }) }, renamed: [], cut: [] } : shapefileSet(set));

/** シェイプファイル一式を、1つの ZIP にまとめる */
const zipSet = (name, files) => zip(Object.entries(files).map(([ext, bytes]) => ({ name: `${name}.${ext}`, bytes })));

/** 作ったファイルを、ダウンロードとして書き出す（フォルダに書けないブラウザ用。いくつかあるときは、1つの ZIP にまとめる） → 開き直すための entry の一覧 */
export async function download(name, files) {
  const [[ext, bytes], ...others] = Object.entries(files), blob = others.length ? await zipSet(name, files) : new Blob([bytes]), full = `${name}.${others.length ? 'zip' : ext}`;
  await writeTarget({ name: full, handle: null }, blob);
  return [{ file: new File([blob], full), handle: null }];
}

/**
 * options = { format（'shp' か 'geojson'）, epsg（出力の座標系）, encoding（.dbf の文字コード）, terrain（地形の値を加えるか）, span（最大勾配を見る区間 m） }
 * surface：地形の値の計算に使う地面（core/surface.js）
 * → { files: { 拡張子: 中身 }, renamed・cut（shapefileSet と同じ）, partial（ラスタのない所を含む地物の数） }
 */
export async function exportLayer(layer, name, surface, { format, epsg, encoding, terrain, span }, progress) {
  const { geometry } = layer, convert = transformer(layer.epsg, epsg);
  const { fields, rows, partial } = terrain ? await addTerrain(layer, surface, span, progress)
    : { fields: layer.fields, rows: layer.features.map((f) => f.values), partial: 0 };
  progress.onProgress('ファイルを作っています', 0.95);
  const shapes = layer.features.map(({ source }) => source && mapPoints(geometry, source, convert));
  return { ...encodeLayer({ name, format, geometry, fields, shapes, rows, epsg, encoding }), partial };
}
