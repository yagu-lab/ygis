/** 飛行範囲や切り抜く範囲などの面（ポリゴン）を、ツールの入力にするための部品（flight-kml.js・terrain-dsm.js・mask.js） */
import { getCrs, isPlane, looksLonLat, misfitOf, transformer } from '../core/crs.js';
import { growBox } from '../core/geometry.js';

const JAPAN = [122, 20, 154, 46.5];              // 日本の、おおよその範囲（経度・緯度）

/** 入力にできる面のレイヤの一覧（js/ui/tool-dialog.js の 'source' の items） */
export const polygonItems = ({ layers }) => layers.filter(({ type, geometry, features }) => type === 'vector' && geometry === 'polygon' && features.length).map((layer) => ({ name: layer.name, layers: [layer] }));

/** 面のデータの座標系。情報がなければ、値が緯度・経度らしければそれ、そうでなければ、相手（ラスタ）と同じ epsg とみなす */
export const epsgOf = ({ epsg: own, sourceExtent }, epsg) => own ?? (looksLonLat(sourceExtent) ? 4326 : epsg);

/** 面の座標が、その座標系のものとしておかしいときの、理由（よければ空） */
export const areaProblem = ({ epsg, sourceExtent }) => (epsg && !isPlane(epsg) && sourceExtent ? placeProblem(sourceExtent, epsg) : '');

const kept = new WeakMap();                      // 地物の一覧 → 前に変換した結果

/** 面の地物 features（座標系 from）の、外周だけを、座標系 to に変換する → { areas: [{ ring, feature }], box（すべてを囲む範囲。面がなければ null）, holes（省いた穴の数） } */
export function outlinesOf(features, from, to) {
  const key = `${from}>${to}`;
  if (kept.get(features)?.key !== key) {
    const convert = transformer(from, to), polygons = features.flatMap((feature) => (feature.source ?? []).map((rings) => ({ rings, feature })));
    const areas = polygons.map(({ rings: [outer], feature }) => ({ ring: outer.map(convert), feature }));
    kept.set(features, { key, value: { areas, box: areas.length ? areas.reduce((box, { ring }) => growBox(ring, box), undefined) : null, holes: polygons.reduce((sum, { rings }) => sum + rings.length - 1, 0) } });
  }
  return kept.get(features).value;
}

/** もとの座標の範囲 box（座標系 epsg）が、使えないときの理由（よければ空） */
export function placeProblem(box, epsg) {
  const misfit = misfitOf(box, epsg);
  if (misfit) return `${misfit}「座標系」を確かめてください。`;
  const toDegrees = transformer(epsg, 4326), [west, south, east, north] = growBox([[box[0], box[1]], [box[2], box[3]]].map(toDegrees));
  return west >= JAPAN[0] && south >= JAPAN[1] && east <= JAPAN[2] && north <= JAPAN[3] ? '' : `${getCrs(epsg).short} では、日本の外になります。「座標系」を確かめてください。`;
}
