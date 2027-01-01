/**
 * 検索の小窓（属性検索・空間検索）に共通の枠。条件を変えるたびに、該当する地物を数え直し、［選択］で、地図と属性テーブルの「選択」にする。
 *  開いたままで、後ろの地図の選択の様子を確かめられるように、動かせる窓にする。
 */
import { num } from '../core/format.js';
import { explain } from '../core/problem.js';
import { inTurns } from '../core/turns.js';
import { option } from './dialog.js';
import { h } from './dom.js';
import { icon } from './icons.js';
import { info } from './info.js';
import { makeWindow } from './window-frame.js';

const SETTLE_MS = 200;                 // 条件を変え終えてから、数え始めるまでの時間
/** 選び方：{ 名前: [画面の文字, (該当する地物, いま選ばれている地物) → 選ぶ地物] } */
const WAYS = {
  replace: ['新しく選ぶ', (hits) => [...hits]],
  add: ['今の選択に追加', (hits, now) => [...new Set([...now, ...hits])]],
  remove: ['今の選択から除く', (hits, now) => [...now].filter((feature) => !hits.has(feature))],
  within: ['今の選択の中から選ぶ', (hits, now) => [...now].filter((feature) => hits.has(feature))],
};

/** 検索できるレイヤ（点・線・面） */
export const searchable = (project) => project.layers.filter(({ type }) => type === 'vector');
/** レイヤを選ぶ欄。layers：検索できるレイヤ、first：初めに選んでおくもの → { input, layer（いま選んであるもの） } */
export function layerSelect(layers, first) {
  const input = h('select', {}, layers.map((layer, i) => option(i, layer.name, layer === first)));
  return { input, get layer() { return layers[input.value]; } };
}
/** 名前（と ⓘ）の付いた欄 */
export const searchField = (label, input, ...notes) => h('div.field', {}, h('div.with-info', {}, h('span', {}, label), notes.length ? info(label, ...notes) : null), input);

/**
 * 検索の小窓を開く
 * title：題、key：窓の位置と大きさを覚えておく名前、size：初めの [幅, 高さ]、nodes：条件の欄、
 * read()：いまの条件 → { layer：入力レイヤ（この中から地物を選ぶ）, start：条件に合うかを調べる関数 (地物, 番号（1から）) → true・false を作る関数。条件がそろっていなければ null を、正しくなければ、理由を書いたエラーを返す }
 * → 条件が変わったことを知らせる関数（欄の 'input' は、知らせなくてよい）
 */
export function openSearch({ title, key, size, nodes, read }, { project, selection, commands }) {
  const heading = h('h2', { title: 'ドラッグ：動かす\nダブルクリック：初めの大きさと位置に戻す' }, title), told = h('span.search-count', { role: 'status' }), problem = h('p.problem', { role: 'alert' });
  const way = h('select', {}, Object.entries(WAYS).map(([id, [label]]) => option(id, label)));
  const zoom = h('button.with-icon', { type: 'button', title: commands.tooltip('zoomSelection'), onclick: () => commands.run('zoomSelection') }, icon('zoomSelection'), 'ズーム');
  const pick = h('button.primary', { type: 'button', onclick: () => apply() }, '選択');
  let found = null, job = new AbortController(), timer = 0;         // found：該当する地物（条件がそろわないときと、調べている間は null）

  const chosenIn = (layer) => (selection.layer?.data === layer.data ? selection.features : new Set());
  /** 件数・選び方・ボタンを、いまの状態に合わせる */
  const show = () => {
    const { layer } = read(), now = chosenIn(layer).size;
    told.textContent = [found && `該当 ${num(found.size)} 件（${num(layer.features.length)} 件中）`, now && `選択中 ${num(now)} 件`].filter(Boolean).join('　');
    for (const each of way.options) each.disabled = each.value !== 'replace' && !now;
    if (!now) way.value = 'replace';
    pick.disabled = !found?.size;
    zoom.disabled = !commands.isEnabled('zoomSelection');
  };
  /** 該当する地物を調べる。途中で条件が変わったら、やめて調べ直す */
  const search = async () => {
    clearTimeout(timer);
    job.abort();
    job = new AbortController();
    const { signal } = job, hits = new Set();
    found = null;
    problem.textContent = '';
    try {
      const { layer, start } = read(), test = start();
      if (test) await inTurns(layer.features, (feature, i) => { if (test(feature, i + 1)) hits.add(feature); }, { onProgress: (text) => { told.textContent = text; }, signal }, '調べています');
      if (test) found = hits;
    } catch (error) {
      if (signal.aborted) return;
      problem.textContent = explain(error);
    }
    show();
  };
  const changed = () => {
    job.abort();
    found = null;
    pick.disabled = true;
    clearTimeout(timer);
    timer = setTimeout(search, SETTLE_MS);
  };
  const apply = async () => {
    if (!found) await search();
    if (!found?.size) return;
    const { layer } = read();
    selection.set(layer, WAYS[way.value][1](found, chosenIn(layer)));
    show();
  };

  const form = h('div.dialog-body', { oninput: changed }, nodes);
  const dialog = h('dialog.search-window', { 'aria-label': title }, heading, form,
    h('div.search-foot', {}, h('label.search-way', {}, '選び方', way), told, problem),
    h('div.dialog-actions', {}, zoom, h('span.gap'), pick, h('button', { type: 'button', onclick: () => dialog.close() }, '閉じる')));
  dialog.addEventListener('keydown', (ev) => { if (ev.key === 'Enter' && !ev.isComposing && ev.target.matches('input')) apply(); });
  const stop = project.on('data', changed);
  dialog.addEventListener('close', () => { stop(); clearTimeout(timer); job.abort(); dialog.remove(); });
  document.body.append(dialog);
  makeWindow(dialog, heading, { key, size, least: [300, 280], atRight: true });
  dialog.showModal();
  search();
  return changed;
}
