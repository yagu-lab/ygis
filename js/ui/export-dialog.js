/** 印刷レイアウトの「エクスポート」の小窓：ファイル形式・解像度・切り抜きを決める。決めた内容は、ブラウザに覚えておく */
import { num, short } from '../core/format.js';
import { getSetting, setSetting } from '../core/settings.js';
import { CANCEL, openDialog, option, segmented } from './dialog.js';
import { h } from './dom.js';
import { info } from './info.js';

const KEY = 'layoutExport';
const FORMATS = [['pdf', 'PDF'], ['jpg', 'JPEG'], ['png', 'PNG']];
const STANDARD = 350;                  // 初めの解像度
const RESOLUTIONS = [150, 200, 300, STANDARD, 600];

/** areaOf(切り抜くか) → 書き出す範囲 { w, h } mm。答え：{ format, dpi, clip }（キャンセルは null） */
export async function askLayoutExport(areaOf) {
  const saved = getSetting(KEY, {}), chosen = {
    format: FORMATS.some(([format]) => format === saved.format) ? saved.format : 'pdf', dpi: RESOLUTIONS.includes(saved.dpi) ? saved.dpi : STANDARD, clip: saved.clip === true,
  };
  const size = h('output'), change = (changes) => { Object.assign(chosen, changes); show(); };
  const formats = segmented('ファイル形式', FORMATS, (format) => change({ format }));
  const resolution = h('select', { onchange: () => change({ dpi: +resolution.value }) }, RESOLUTIONS.map((dpi) => option(dpi, `${dpi} DPI${dpi === STANDARD ? '（標準）' : ''}`, dpi === chosen.dpi)));
  const clip = h('input', { type: 'checkbox', checked: chosen.clip, onchange: () => change({ clip: clip.checked }) });
  const show = () => {
    const { w, h: tall } = areaOf(chosen.clip), dots = (length) => num(Math.round(length / 25.4 * chosen.dpi));
    formats.sync(chosen.format);
    size.textContent = `${short(+w.toFixed(1))} × ${short(+tall.toFixed(1))} mm${chosen.format === 'pdf' ? '' : `（${dots(w)} × ${dots(tall)} px）`}`;
  };
  show();
  const answer = await openDialog('レイアウトをエクスポート', [
    h('div.named-select', {}, 'ファイル形式', formats.node),
    h('label.named-select', {}, '解像度', resolution),
    h('div.with-info', {}, h('label.check', {}, clip, 'グラフィックス範囲でクリップ'), info('グラフィックス範囲でクリップ', 'パーツをすべて囲む範囲を、2 mm の余白を付けて切り抜きます。図枠は入りません。')),
    h('div.named-select', {}, '出来上がり', size),
  ], [CANCEL, ['保存先を選ぶ…', () => ({ ...chosen }), true]]);
  if (answer) setSetting(KEY, answer);
  return answer;
}
