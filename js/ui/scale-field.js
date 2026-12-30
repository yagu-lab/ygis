/** 印刷レイアウトの、マップフレームの「縮尺」の欄：数字を入れるか、▾ からよく使う縮尺を選ぶ。ツールバーと「プロパティ」パネルで使う */
import { num, scaleFrom } from '../core/format.js';
import { h } from './dom.js';
import { opensMenu } from './menu.js';

const PRESETS = [250, 500, 1000, 2500, 5000, 10000, 25000, 50000];

/** よく使う縮尺の選択肢（メニューの中身） */
export const scaleItems = (paper) => PRESETS.map((scale) => ({ label: `1:${num(scale)}`, disabled: !paper.scaleText, checked: paper.sheet.map?.scale === scale, run: () => paper.setScale(scale) }));

/** paper：レイアウトの画面（LayoutView） → { node, sync（いまの縮尺を示す） } */
export function scaleField(paper) {
  const input = h('input', { type: 'text', inputMode: 'numeric', autocomplete: 'off', 'aria-label': 'マップフレームの縮尺', title: 'マップフレームの縮尺（例：2500）' });
  const sync = () => {
    const { scaleText } = paper;
    for (const part of [input, more]) part.disabled = !scaleText;
    if (document.activeElement !== input) input.value = scaleText || '—';
  };
  input.onfocus = () => input.select();
  input.onchange = () => {
    const scale = scaleFrom(input.value);
    if (scale > 0) paper.setScale(scale);
    input.value = paper.scaleText;
  };
  input.onkeydown = (ev) => {
    if (ev.isComposing || !['Enter', 'Escape'].includes(ev.key)) return;
    if (ev.key === 'Escape') input.value = paper.scaleText;
    input.blur();
  };
  const more = opensMenu(h('button', { type: 'button', title: 'よく使う縮尺から選ぶ', 'aria-label': 'よく使う縮尺' }, '▾'), () => scaleItems(paper));
  sync();
  return { node: h('span.scale-field', {}, h('span', {}, '縮尺'), input, more), sync };
}
