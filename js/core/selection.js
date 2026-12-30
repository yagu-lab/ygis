/**
 * 選ばれている地物。地図・属性テーブル・計測結果は、どれもこれを見る（どこで選んでも、ほかがそろって変わる）。
 *  'change'：選ばれているものが変わった（地物の形が変わったときも）
 */
import { Emitter } from './emitter.js';
import { growBox } from './geometry.js';

export class Selection extends Emitter {
  layer = null;
  features = new Set();                // 選んだ順

  constructor(project) {
    super();
    this.project = project;
    project.on('layers', () => { if (this.layer && !project.layers.includes(this.layer)) this.clear(); });
    project.on('crs', () => this.emit('change'));
    project.on('data', (data) => {
      if (this.layer?.data !== data) return;
      const alive = new Set(data.features);
      this.features = new Set([...this.features].filter((f) => alive.has(f)));
      this.emit('change');
    });
  }

  /** 最後に選んだ地物（計測結果に出すもの） */
  get current() { return [...this.features].at(-1) ?? null; }

  /** 選ばれている地物をすべて含む範囲 [西, 南, 東, 北] */
  get extent() { return growBox([...this.features].flatMap(({ box }) => (box ? [box.slice(0, 2), box.slice(2)] : []))); }

  /** layer の features だけが選ばれた状態にする。そのレイヤを、レイヤパネルでも選択中にする */
  set(layer, features) {
    if (!layer && !this.layer) return;
    this.layer = features.length ? layer : null;
    this.features = new Set(features);
    if (this.layer) this.project.select(layer);
    this.emit('change');
  }

  /** 1つを、選択に加える・外す（別のレイヤのものなら、選び直しになる） */
  toggle(layer, feature) {
    if (layer.data !== this.layer?.data) { this.set(layer, [feature]); return; }
    const next = [...this.features].filter((f) => f !== feature);
    this.set(layer, next.length === this.features.size ? [...next, feature] : next);
  }

  clear() { this.set(null, []); }
}
