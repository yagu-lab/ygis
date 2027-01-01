/** 地物の切り取り・コピー・貼り付け。属性は、表計算ソフトにも貼り付けられる形で、クリップボードにも入れる */
import { transformer } from '../core/crs.js';
import { mapPoints } from '../core/geometry.js';
import { GEOMETRY_NAMES } from '../layers/vector-layer.js';
import { putText, rowsText } from '../ui/clipboard.js';
import { fitValue, showValue } from '../ui/field-input.js';
import { notify } from '../ui/messages.js';

export class FeatureClipboard {
  #held = null;                        // { geometry, epsg（図形の座標系）, names, items: [{ shape, values }] }

  constructor(project, editor, selection) { Object.assign(this, { project, editor, selection }); }

  get isEmpty() { return !this.#held; }

  copy(layer, features) {
    const { geometry } = layer, names = layer.fields.map((field) => field.name), items = features.map(({ shape, values }) => ({ shape, values: names.map((_, k) => values[k] ?? null) }));
    this.#held = geometry ? { geometry, epsg: this.project.epsg, names, items } : null;               // 表の行は、表計算ソフトに貼り付けるだけ
    putText(rowsText([names, ...items.map(({ values }) => values.map(showValue))]));
    notify('success', `${features.length} ${geometry ? '件の地物' : '行'}をコピーしました`);
  }

  /** 編集中のレイヤに貼り付けて、選ぶ（場所はそのまま。属性は、同じ名前のフィールドに入る） */
  paste() {
    const { geometry, epsg, names, items } = this.#held, { layer } = this.editor;
    if (layer.geometry !== geometry) {
      notify('warning', '貼り付けられません', `コピーした地物は「${GEOMETRY_NAMES[geometry]}」、編集中のレイヤは「${GEOMETRY_NAMES[layer.geometry]}」です。`);
      return;
    }
    const convert = transformer(epsg, this.project.epsg), find = (name) => names.findIndex((other) => other.toUpperCase() === name.toUpperCase()), columns = layer.fields.map(({ name }) => find(name));
    const add = items.map(({ shape, values }) => ({
      shape: shape && mapPoints(geometry, shape, convert),
      values: layer.fields.map((field, k) => (columns[k] < 0 ? null : fitValue(values[columns[k]], field))),
    }));
    this.selection.set(layer, this.editor.apply('地物の貼り付け', { add }));
    notify('success', `${items.length} 件の地物を貼り付けました`, layer.name);
  }
}
