/**
 * 地図の真ん中に出すお知らせ。1枚に、題・説明の行・ボタンの行を、縦に並べる。
 *  地図の操作をふさがないよう、お知らせは、どこを押しても閉じる。ただの報告（説明だけの 'info' と 'success'）は、地図を触ったときにも閉じる。
 *  kind：'info' 'success' 'warning' 'error'、text：説明（文字か、1行ずつの一覧）、actions：続けてできることのボタン [[文字, 押したときの処理]]
 */
import { $, h } from './dom.js';
import { icon } from './icons.js';

const SECONDS = { info: 8, success: 5, warning: 14, error: 0 };   // 0 は閉じるまで残す
const WITH_ACTION = 25;                                           // ボタンのあるお知らせは、押す間がとれるよう長く出す
const MOST = 4;                                                   // 同時に出す数
const MARKS = { info: 'info', success: 'done', warning: 'warning', error: 'failed' };

/** 数字と単位（0.5 m など）の間で、行が折り返さないように */
const joinUnits = (text) => text.replace(/(\d) (?=(?:m|ha|km|KB|MB|GB)(?![a-z]))/g, '$1\u00a0');

const all = () => [...$('messages').querySelectorAll('.message')];
/** 2枚以上あるときだけ、「すべて閉じる」を出す */
const syncCloser = () => {
  const several = all().length > 1, closer = $('messages').querySelector('.close-all');
  if (several && !closer) $('messages').append(h('button.close-all', { type: 'button', onclick: () => { all().forEach((bar) => bar.remove()); syncCloser(); } }, 'お知らせをすべて閉じる'));
  else if (several) $('messages').append(closer);
  else closer?.remove();
};

/** お知らせを、地図の真ん中のほかに、もう1か所へも伝える（地図が隠れる大きな小窓を開いている間）。show(種類, 題, 説明)。null でやめる */
let copyTo = null;
export const copyNotices = (show) => { copyTo = show; };

export function notify(kind, title, text = '', actions = []) {
  copyTo?.(kind, title, text);
  const close = () => { bar.remove(); syncCloser(); }, lines = [text].flat().filter(Boolean);
  const isReport = !actions.length && (kind === 'info' || kind === 'success');
  const bar = h(`div.message.${kind}${isReport ? '.report' : ''}`, { role: kind === 'error' ? 'alert' : 'status', title: 'クリックで閉じる', onclick: () => { if (getSelection().isCollapsed) close(); } }, icon(MARKS[kind]),
    h('div.message-body', {}, h('strong', {}, title), lines.map((line) => h('p', {}, joinUnits(line))),
      actions.length ? h('div.message-actions', {}, actions.map(([label, run]) => h('button', { type: 'button', onclick: () => { close(); run(); } }, label))) : null),
    h('button.icon-button', { type: 'button', title: '閉じる', onclick: close }, icon('close')));
  $('messages').append(bar);
  all().slice(0, -MOST).forEach((old) => old.remove());
  syncCloser();
  if (SECONDS[kind]) setTimeout(close, (actions.length ? WITH_ACTION : SECONDS[kind]) * 1000);
}

for (const type of ['pointerdown', 'wheel']) {
  $('map').addEventListener(type, ({ target }) => {
    if (type === 'pointerdown' && $('messages').contains(target)) return;      // お知らせの文字や × を押したとき
    $('messages').querySelectorAll('.report').forEach((bar) => bar.remove());
    syncCloser();
  }, { capture: true, passive: true });
}
