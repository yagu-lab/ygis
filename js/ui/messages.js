/**
 * 地図の真ん中に出すお知らせ。1枚に、題・説明の行・ボタンの行を、縦に並べる。1つの操作の結果は、呼ぶ側で1枚にまとめておく。
 *  地図の操作をふさがないよう、お知らせは、どこを押しても閉じる。ただの報告（説明だけの 'info' と 'success'）は、地図を触ったときと、次のお知らせが出るときにも閉じる。
 *  kind：'info' 'success' 'warning' 'error'、text：説明（文字か、1行ずつの一覧）、actions：続けてできることのボタン [[文字, 押したときの処理]]
 */
import { $, h } from './dom.js';
import { icon } from './icons.js';

const SECONDS = { info: 5, success: 4, warning: 10, error: 0 };   // 0 は閉じるまで残す
const WITH_ACTION = 15;                                           // ボタンのあるお知らせは、押す間がとれるよう長く出す
const MOST = 2;                                                   // 同時に出す数
const MARKS = { info: 'info', success: 'done', warning: 'warning', error: 'failed' };

/** 数字と単位（0.5 m など）の間で、行が折り返さないように */
const joinUnits = (text) => text.replace(/(\d) (?=(?:m|ha|km|KB|MB|GB)(?![a-z]))/g, '$1\u00a0');

const closeReports = () => $('messages').querySelectorAll('.report').forEach((bar) => bar.remove());

/** お知らせを、地図の真ん中のほかに、もう1か所へも伝える（地図が隠れる大きな小窓を開いている間）。show(種類, 題, 説明)。null でやめる */
let copyTo = null;
export const copyNotices = (show) => { copyTo = show; };

export function notify(kind, title, text = '', actions = []) {
  copyTo?.(kind, title, text);
  const close = () => bar.remove(), lines = [text].flat().filter(Boolean), said = [title, ...lines].join('\n');
  const isReport = !actions.length && (kind === 'info' || kind === 'success');
  const bar = h(`div.message.${kind}${isReport ? '.report' : ''}`, { role: kind === 'error' ? 'alert' : 'status', title: 'クリックで閉じる', onclick: () => { if (getSelection().isCollapsed) close(); } }, icon(MARKS[kind]),
    h('div.message-body', {}, h('strong', {}, title), lines.map((line) => h('p', {}, joinUnits(line))),
      actions.length ? h('div.message-actions', {}, actions.map(([label, run]) => h('button', { type: 'button', onclick: () => { close(); run(); } }, label))) : null),
    h('button.icon-button', { type: 'button', title: '閉じる', onclick: close }, icon('close')));
  bar.dataset.said = said;

  closeReports();
  const host = $('messages'), others = () => [...host.children];
  others().filter(({ dataset }) => dataset.said === said).forEach((old) => old.remove());                         // 同じ内容のものは、新しいほうだけにする
  while (host.children.length >= MOST) (others().find((old) => !old.matches('.error')) ?? host.firstChild).remove();      // 失敗のお知らせは、できるだけ残す
  host.append(bar);
  if (!SECONDS[kind]) return;
  let timer = 0;
  const wait = () => { timer = setTimeout(close, (actions.length ? WITH_ACTION : SECONDS[kind]) * 1000); };
  wait();
  if (isReport) return;
  bar.addEventListener('pointerenter', () => clearTimeout(timer));                                                 // 読んでいる間は、消さない
  bar.addEventListener('pointerleave', wait);
}

for (const type of ['pointerdown', 'wheel']) {
  $('map').addEventListener(type, ({ target }) => {
    if (type !== 'pointerdown' || !$('messages').contains(target)) closeReports();      // お知らせの文字や × を押したときは、そちらに任せる
  }, { capture: true, passive: true });
}
