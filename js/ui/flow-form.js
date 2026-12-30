/** 「水の流れ」レイヤの設定欄：粒の数・速さ・色（「プロパティ」パネルとレイヤプロパティで、同じものを使う） → { nodes, sync } */
import { num, short } from '../core/format.js';
import { FLOW_LIMITS } from '../layers/flow-layer.js';
import { colorField } from './color-field.js';
import { h } from './dom.js';
import { runAll, slider } from './form-parts.js';

export function flowForm(layer, project) {
  const { style } = layer, updates = [], set = (changes) => project.setStyle(layer, changes);
  const color = colorField('粒の色', (value) => set({ color: value })), trouble = h('p.problem');
  updates.push(() => {
    color.show(style.color);
    trouble.textContent = layer.trouble ? `⚠ ${layer.trouble}` : '';
    trouble.hidden = !layer.trouble;
  });
  return {
    nodes: [trouble, slider(updates, style, set, ['粒の数', 'grains', ...FLOW_LIMITS.grains, 250, (value) => num(value)]), slider(updates, style, set, ['速さ', 'speed', ...FLOW_LIMITS.speed, 0.25, (value) => `×${short(value)}`]), h('div.color-field', {}, '粒の色', color.node)],
    sync: runAll(updates),
  };
}
