/**
 * 「水の流れ」レイヤ：地形の上を流れる雨水を、粒の動きで見せる（描き方は js/map/flow-painter.js）。画面だけのもので、印刷や書き出しには出ない。
 *  元のファイルは持たず、もとにする DEM（grounds）と解析範囲（within）から、開くたびに流れの表（field）を作り直す（js/app/water-flow.js）。
 */
import { within as between } from '../core/format.js';
import { LayerNode } from './layer-node.js';

/** 粒の数と速さの、選べる範囲 */
export const FLOW_LIMITS = { grains: [500, 6000], speed: [0.25, 3] };
/** ファイルに記録されていた見た目の設定が、使えるものかを調べる関数 */
export const FLOW_CHECKS = { grains: between(...FLOW_LIMITS.grains), speed: between(...FLOW_LIMITS.speed) };
/** ファイルに記録されていた解析範囲（js/app/flow-range.js の spec）を確かめる（使えない形なら null） */
export const usableRange = (spec) => (typeof spec?.uid === 'string' && (!spec.picks || (Array.isArray(spec.picks) && spec.picks.every(Number.isInteger)))
  ? { uid: spec.uid, picks: spec.picks ?? null, of: +spec.of || 0, whole: !!spec.whole } : null);
/** 初めの見た目。grains：画面に出す粒の数、speed：速さ（1 がふつう）、color：粒の色 */
const firstStyle = () => ({ grains: 2500, speed: 1, color: '#2b7bd6' });

export class FlowLayer extends LayerNode {
  type = 'flow';
  extent = null;                  // 範囲は、もとの DEM と同じなので、持たない
  trouble = '';                   // 流せないときの理由（レイヤパネルに ⚠ を出す）
  field = null;                   // 流れの表（js/app/hydrology.js の fieldOf）
  made = null;                    // field か trouble の、もとにしたもの（js/app/water-flow.js）
  style = firstStyle();

  /** grounds：もとにする DEM のレイヤの uid（重なる所では、前のものを使う）、within：解析範囲の決め方（js/app/flow-range.js の spec。DEM 全体なら null） */
  constructor({ name, grounds, within = null }) {
    super();
    Object.assign(this, { name, grounds, within });
  }

  get fileName() { return this.name; }

  resetStyle() { Object.assign(this.style, firstStyle()); }

  duplicate() {
    const { style, opacity, field, trouble, made } = this;
    return Object.assign(new FlowLayer(this), { style: { ...style }, opacity, field, trouble, made });
  }
}
