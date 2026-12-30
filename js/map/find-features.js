/** 画面の点の近くにある地物・頂点・線を探す */
import { distanceToLine, inBox, insidePolygon, linesOf, meetsBox, nearestOnLine } from '../core/geometry.js';
import { heightsOf, widestOf } from '../layers/vector-layer.js';

const REACH_PX = 6;                    // クリックした所から、この px 以内の地物を拾う
const MAX_HITS = 50;
const SNAP_PX = 12;                    // 描くとき、この px 以内にある頂点・線に吸い付く

const reachOf = (view, point, px) => view.metersPerPixelAt(point) * px;

/** 点 at から reach 以内に図形があるか（面は中も含む） */
function touches(geometry, shape, at, reach) {
  if (geometry === 'point') return shape.some(([x, y]) => Math.hypot(x - at[0], y - at[1]) <= reach);
  if (geometry === 'polygon' && shape.some((polygon) => insidePolygon(at, polygon))) return true;
  return linesOf(geometry, shape).some((line) => distanceToLine(at, line) <= reach);
}

/** 3D で、標高に置いた点（heights：地物 → 標高。なければ、地面の上）のうち、画面の点から reach px 以内に見えている地物。近いものほど前 */
function pointsNear({ rig, project }, features, heights, { px, py }, reach) {
  const gapOf = (feature) => Math.min(...(feature.shape ?? []).map(([e, n]) => {
    const seen = rig.toScreen({ e, n, z: heights(feature) ?? project.footing.heightAt(e, n) ?? rig.origin.z });
    return seen ? Math.hypot(seen.px - px, seen.py - py) : Infinity;
  }));
  return features.map((feature) => ({ feature, gap: gapOf(feature) })).filter(({ gap }) => gap <= reach).sort((a, b) => a.gap - b.gap).map(({ feature }) => feature);
}

/** 画面の点 { px, py } にある地物 [{ layer, feature }]。上のレイヤほど前。面の中の線や点を選べるよう、面はあとに回す */
export function featuresAt(view, layers, { px, py }) {
  const hits = [], point = view.pickGround(px, py), at = point && [point.e, point.n];
  for (const layer of layers) {
    if (layer.type !== 'vector' || !layer.shown) continue;
    const pixels = REACH_PX + (layer.geometry === 'point' ? layer.style.size : widestOf(layer)) / 2, heights = view.is3d && heightsOf(layer);
    if (heights) {                                   // 標高に置いた点は、地面から離れているので、画面の上の近さで探す
      hits.push(...pointsNear(view, layer.features, heights, { px, py }, pixels).map((feature) => ({ layer, feature })));
      continue;
    }
    if (!point) continue;
    const reach = reachOf(view, point, pixels);
    for (const feature of layer.features) {
      if (feature.shape && inBox(at, feature.box, reach) && touches(layer.geometry, feature.shape, at, reach)) hits.push({ layer, feature });
    }
  }
  const isArea = ({ layer }) => layer.geometry === 'polygon';
  return [...hits.filter((hit) => !isArea(hit)), ...hits.filter(isArea)].slice(0, MAX_HITS);
}

/** 範囲 [西, 南, 東, 北] に少しでも掛かる地物 */
export const featuresIn = (layer, box) => layer.features.filter((f) => f.shape && meetsBox(layer.geometry, f.shape, f.box, box));

/** 吸い付く相手を探す → { point: [x, y], kind: 'vertex'（頂点）か 'edge'（線の途中） }（なければ null）。skip：相手にしない点（動かしている頂点）、features：相手にしない地物の集まり（動かしている地物） */
export function snapAt(view, layers, point, { skip = null, features = null } = {}) {
  const at = [point.e, point.n], reach = reachOf(view, point, SNAP_PX);
  let vertex = { distance: reach }, edge = { distance: reach };
  const done = new Set();
  for (const layer of layers) {
    if (layer.type !== 'vector' || !layer.shown || done.has(layer.data)) continue;
    done.add(layer.data);
    for (const feature of layer.features) {
      const { shape, box } = feature;
      if (!shape || !inBox(at, box, reach) || features?.has(feature)) continue;
      const lines = linesOf(layer.geometry, shape);
      for (const candidate of layer.geometry === 'point' ? shape : lines.flat()) {
        const distance = candidate === skip ? Infinity : Math.hypot(candidate[0] - at[0], candidate[1] - at[1]);
        if (distance < vertex.distance) vertex = { distance, point: candidate };
      }
      if (vertex.point) continue;
      for (const line of lines) {
        const found = nearestOnLine(at, line);
        if (found.distance < edge.distance && line[found.index] !== skip && line[found.index + 1] !== skip) edge = found;
      }
    }
  }
  return vertex.point ? { point: vertex.point, kind: 'vertex' } : edge.point ? { point: edge.point, kind: 'edge' } : null;
}
