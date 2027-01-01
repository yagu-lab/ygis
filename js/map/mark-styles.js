/**
 * 地図の上に一時的に描く図形の見た目（MapView.mark に渡す style。項目は VectorLayer と同じ）と、地物の強調。
 *  地物の強調の色は、2つだけ：黄色＝「地物を選択」で選んだもの、赤＝地物情報で見ているもの（中も塗る）と、編集の道具が相手にしているもの（辺だけ）
 */
import { linesOf } from '../core/geometry.js';

/** 線と面：線と塗りを、同じ色で描く */
const shape = (color, width, fillOpacity = 0.35) => ({ color, width, fill: true, fillColor: color, fillOpacity });
/** 白い縁の付いた丸 */
const dot = (color, size) => ({ color: '#ffffff', width: size * 0.16, size, fill: true, fillColor: color, fillOpacity: 1 });
const RED = '#ff2a1a';

export const SKETCH_STYLE = shape('#ff2d92', 2.5, 0.18);
export const VERTEX_STYLE = dot('#ff2d92', 9);
export const NODE_STYLE = dot(RED, 9);                  // 頂点ツールの、頂点
export const MIDDLE_STYLE = { ...dot(RED, 12), width: 1.5, plus: true };      // 頂点ツールの、辺の真ん中の ＋（つまむと、頂点が増える）
export const GRIP_STYLE = dot('#ff7a00', 15);           // つかめる頂点に重なったとき・選んだ頂点
export const SNAP_STYLE = dot('#00b7ff', 17);
export const PROFILE_STYLE = shape('#ff7a00', 3.5);
/** 地点の集水域：吸着ガイドの破線・求めた面（面積の文字付き）・流出口・カーソルの下の地点 */
export const GUIDE_STYLE = shape('#3f86c2', 1.4);
export const BASIN_STYLE = { ...shape('#1f5f9e', 2, 0.3), labels: true, labelField: '', labelDecimals: 2, labelUnit: 'ha', labelSize: 14, labelColor: '#123a63', labelHalo: true, labelHaloColor: '#ffffff', labelHaloWidth: 2 };
export const OUTLET_STYLE = dot('#1f5f9e', 12);
export const PROBE_STYLE = dot('#00a3e0', 11);
export const SPOT_STYLE = dot('#ff3b00', 17);           // 断面図の上のマウスの位置

const SELECT_COLOR = '#ffe500', HALO_COLOR = '#4a3b00';
const RED_HALO = '#ffffff';
const HALO_LIMIT = 3000;                                 // 選んだ地物がこれより多いときは、縁取りを省く

/** layer の地物 features を強調する mark の内容。grow：もとの線の太さ・点の大きさより、どれだけ大きくするか px */
const emphasis = ({ geometry, fields, style }, features, color, grow, fillOpacity) => ({
  geometry, fields, features, style: geometry === 'point' ? { ...dot(color, style.size + grow), heightField: style.heightField } : shape(color, style.width + grow, fillOpacity),
});

/** 選ばれている地物を、黄色で強調する（写真の上でも見えるよう、暗い縁取りを付ける）。隠しているレイヤのものと、図形のない表の行は出さない */
export function markSelection(view, { layer, features }) {
  const list = layer?.geometry && layer.shown ? [...features] : [];
  view.mark('selectionHalo', list.length && list.length <= HALO_LIMIT ? emphasis(layer, list, HALO_COLOR, 6, 0) : null);
  view.mark('selection', list.length ? emphasis(layer, list, SELECT_COLOR, 3, 0.45) : null);
}

/** 地物情報で見ている地物 { layer, feature } を、赤い枠と半透明の赤で強調する（なければ null で、消す） */
export function markFound(view, found) {
  const isShown = !!found?.layer.shown && !!found.feature.shape;
  view.mark('foundHalo', isShown ? emphasis(found.layer, [found.feature], RED_HALO, 5, 0) : null);
  view.mark('found', isShown ? emphasis(found.layer, [found.feature], RED, 2.5, 0.35) : null);
}

/** 編集の道具が相手にしている図形（layer の地物と同じ持ち方）を、赤い辺で示す（点は、赤い丸）。shapes が空なら消す */
export function markTarget(view, layer, shapes = []) {
  const look = (color, grow) => {
    const { geometry, style } = layer;
    if (geometry === 'point') return { geometry, features: shapes.map((each) => ({ shape: each })), style: dot(color, style.size + grow) };
    return { geometry: 'line', features: shapes.map((each) => ({ shape: linesOf(geometry, each) })), style: shape(color, style.width + grow) };
  };
  view.mark('targetHalo', shapes.length ? look(RED_HALO, 4) : null);
  view.mark('target', shapes.length ? look(RED, 1.5) : null);
}
