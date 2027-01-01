/**
 * 「プロパティ」パネル：選択中のレイヤの「シンボロジ」（見た目）「ラベル」（点・線・面だけ）「情報」と、「計測結果」を表示する（詳しい設定は、レイヤプロパティの画面：layer-properties.js）。
 *  印刷レイアウトを開いている間は、「計測結果」の代わりに、用紙の上の「パーツ」の設定（layout-form.js）を出す。
 */
import { table } from './dialog.js';
import { h } from './dom.js';
import { layerInfo } from './layer-info.js';
import { layoutForm } from './layout-form.js';
import { notify } from './messages.js';
import { kindField } from './raster-form.js';
import { labelForm, styleFileBox, styleForm } from './style-form.js';

const TABS = [['part', 'パーツ'], ['style', 'シンボロジ'], ['labels', 'ラベル'], ['info', '情報'], ['result', '計測結果']];

/** パネルを作る（paper：印刷レイアウトの画面） → { node, show(タブの名前)：そのタブに切り替える } */
export function buildPropertyPanel({ project, view, results, commands, loader, paper }) {
  const host = h('div.properties');
  let tab = 'style', mapTab = tab;          // mapTab：「マップ」に戻ったときに出すタブ
  const show = (id) => { tab = id; render(); };
  let sync = null;             // 見た目の設定が変わったとき、表示中の入力欄をそろえる関数

  const render = () => {
    const isMany = project.picked.length > 1, layer = isMany ? null : project.selected, hasLabels = layer?.type === 'vector', hasStyle = layer?.type !== 'table';
    const shown = !hasStyle && ['style', 'labels'].includes(tab) ? 'info' : tab === 'labels' && !hasLabels ? 'style' : tab;
    sync = null;
    const body = h('div.property-body', { role: 'tabpanel' });
    if (shown === 'result') body.append(...results.body());
    else if (shown === 'part') {
      const form = layoutForm(paper, project);
      body.append(...form.nodes);
      sync = form.sync;
    }
    else if (isMany) body.append(h('p.small', {}, `${project.picked.length} 個を選択中です。見た目を変えるときは、1つだけ選びます。`));
    else if (layer?.type === 'missing') body.append(...missingBody(layer));
    else if (layer?.type === 'group') body.append(table(groupRows(layer), 'table.info'));
    else if (layer && shown === 'info') body.append(...layerInfo(layer, project).flatMap(([title, rows]) => [h('h3.info-heading', {}, title), table(rows, 'table.info')]));
    else if (layer) {
      const form = shown === 'labels' ? labelForm(layer, project) : styleForm(layer, project, view);
      if (layer.type === 'dem') body.append(kindField(layer, loader));
      body.append(...[...form.nodes, styleFileBox(layer, project, notify)].filter(Boolean));
      sync = form.sync;
    }
    host.replaceChildren(h('div.tabs', { role: 'tablist' }, TABS.filter(([id]) => (id === 'labels' ? hasLabels : id === 'style' ? hasStyle : id === 'part' ? paper.isOpen : id !== 'result' || !paper.isOpen)).map(([id, label]) => h('button', {
      type: 'button', role: 'tab', 'aria-selected': String(id === shown), onclick: () => show(id),
    }, label))), body);
    sync?.();
  };

  project.on('selection', () => show(tab === 'part' && project.selected ? 'style' : tab));
  project.on('layers', () => { if (tab === 'part') sync(); else render(); });
  project.on('style', (layer) => {
    if (layer !== project.selected && tab !== 'part') return;
    if (sync) sync(); else if (tab !== 'result') render();
  });
  project.on('data', (data) => {
    if (['result', 'part'].includes(tab) || project.selected?.data !== data) return;
    const { scrollTop } = host.lastChild;
    render();
    host.lastChild.scrollTop = scrollTop;
  });
  view.on('mode', () => sync?.());
  results.on('change', () => { if (tab === 'result') render(); });
  results.on('found', () => show('result'));
  paper.on('place', () => {
    if (paper.isOpen) mapTab = tab;
    show(paper.isOpen ? 'part' : mapTab);
  });
  paper.sheet.on('select', () => { if (paper.isOpen) show(tab === 'part' || paper.sheet.selected ? 'part' : tab); });
  const follow = () => { if (tab === 'part') sync(); };
  paper.sheet.on('change', follow);
  paper.book.on('change', follow);
  paper.on('active', follow);
  paper.on('drawn', follow);
  render();
  return { node: host, show };

  /** 元ファイルが見つからないレイヤ */
  function missingBody(layer) {
    const button = (id) => h('button', { type: 'button', onclick: () => commands.run(id) }, commands.get(id).label);
    return [
      h('p.problem', {}, '⚠ 元のファイルが見つかりません'),
      table([['ファイル', layer.fileName], ['理由', layer.reason]], 'table.info'),
      h('div.buttons', {}, button('repairLayer'), button('repair')),
    ];
  }
}

const groupRows = (group) => [['種類', 'グループ'], ['中のレイヤ', group.layers.map((l) => l.name).join('、') || 'なし']];
