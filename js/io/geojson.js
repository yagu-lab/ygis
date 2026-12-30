/** GeoJSON の読み書き */
import { detectFromText, getCrs } from '../core/crs.js';
import { mapPoints, signedArea } from '../core/geometry.js';
import { Problem } from '../core/problem.js';

const KINDS = {
  Point: ['point', (c) => [c]], MultiPoint: ['point', (c) => c],
  LineString: ['line', (c) => [c]], MultiLineString: ['line', (c) => c],
  Polygon: ['polygon', (c) => [c]], MultiPolygon: ['polygon', (c) => c],
};
const DEPTH = { point: 1, line: 2, polygon: 3 };                       // 図形の持ち方（shapefile.js）の、入れ子の深さ
const xy = ([x, y]) => [x, y];
const isSound = (list, depth) => Array.isArray(list) && (depth ? list.length > 0 && list.every((item) => isSound(item, depth - 1)) : Number.isFinite(list[0]) && Number.isFinite(list[1]));

/**
 * GeoJSON を読む → { crs（crs.js の判別結果。省略されていれば WGS84）, sets: [{ geometry, fields, features: [{ shape, values }], extra（高さ付きなら 'Z'） }], skipped（図形を読み取れず、除いた数） }
 * 点・線・面が混ざっているときは、QGIS と同じく種類ごとに分ける。
 */
export function readGeoJson(text) {
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    throw new Problem('GeoJSON として読み取れません。壊れている可能性があります。');
  }
  const features = data?.type === 'FeatureCollection' ? data.features : data?.type === 'Feature' ? [data] : data?.coordinates || data?.geometries ? [{ geometry: data }] : null;
  if (!Array.isArray(features)) throw new Problem('GeoJSON の地物がありません。');

  const sets = new Map();
  let skipped = 0;
  const put = (geometry, properties) => {
    if (geometry?.type === 'GeometryCollection' && Array.isArray(geometry.geometries)) { geometry.geometries.forEach((g) => put(g, properties)); return; }
    const [kind, toShape] = KINDS[geometry?.type] ?? [], shape = toShape?.(geometry.coordinates);
    if (!kind || !isSound(shape, DEPTH[kind])) { skipped++; return; }
    if (!sets.has(kind)) sets.set(kind, { geometry: kind, names: new Map(), rows: [], extra: '' });
    const set = sets.get(kind);
    if (firstPoint(shape).length > 2) set.extra = 'Z';
    Object.keys(properties).forEach((name) => { if (!set.names.has(name)) set.names.set(name, set.names.size); });
    set.rows.push({ shape: mapPoints(kind, shape, xy), properties });
  };
  features.forEach((feature) => put(feature?.geometry, Object(feature?.properties)));

  const named = data.crs?.properties?.name;
  return {
    skipped,
    crs: named ? detectFromText(named) : { epsg: 4326 },
    sets: [...sets.values()].map(({ geometry, names, rows, extra }) => {
      const fields = [...names.keys()].map((name) => ({ name, ...typeOf(rows.map((r) => r.properties[name])) }));
      return { geometry, fields, extra, features: rows.map(({ shape, properties }) => ({ shape, values: fields.map(({ name }) => plain(properties[name])) })) };
    }),
  };
}

const firstPoint = (shape) => { let p = shape; while (Array.isArray(p[0])) p = p[0]; return p; };
const plain = (value) => (value === undefined || value === null ? null : typeof value === 'object' ? JSON.stringify(value) : value);

/** 値の並びから、.dbf に合わせたフィールドの型を決める */
function typeOf(values) {
  const present = values.filter((v) => v !== null && v !== undefined);
  if (present.length && present.every((v) => typeof v === 'number')) return { type: 'N', length: 0, decimals: 0 };
  if (present.length && present.every((v) => typeof v === 'boolean')) return { type: 'L', length: 1, decimals: 0 };
  return { type: 'C', length: 0, decimals: 0 };
}

/** GeoJSON（文字）を作る。epsg が緯度経度でないときは、座標系の番号も書く */
export function writeGeoJson({ name, geometry, fields, features, epsg }) {
  const geographic = getCrs(epsg).kind === 'geographic', digits = geographic ? 9 : 4;
  const round = ([x, y]) => [+x.toFixed(digits), +y.toFixed(digits)];
  const type = { point: 'Point', line: 'LineString', polygon: 'Polygon' }[geometry];
  const encode = (shape) => {
    let coordinates = mapPoints(geometry, shape, round);
    // 面は、外側の輪を反時計回り・穴を時計回りにそろえる（GeoJSON の決まり。.shp とは逆）
    if (geometry === 'polygon') coordinates = coordinates.map((polygon) => polygon.map((ring, i) => ((signedArea(ring) > 0) === (i === 0) ? ring : ring.toReversed())));
    return coordinates.length === 1 ? { type, coordinates: coordinates[0] } : { type: `Multi${type}`, coordinates };
  };
  return JSON.stringify({
    type: 'FeatureCollection', name,
    ...(geographic ? {} : { crs: { type: 'name', properties: { name: `urn:ogc:def:crs:EPSG::${epsg}` } } }),
    features: features.map(({ shape, values }) => ({
      type: 'Feature', properties: Object.fromEntries(fields.map((field, k) => [field.name, values[k] ?? null])), geometry: shape && encode(shape),
    })),
  });
}
