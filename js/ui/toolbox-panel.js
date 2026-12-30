/** プロセッシングツールボックス：解析・変換のツールを、分類ごとの木で並べる（中身は js/processing/index.js の一覧から、自動でできる） */
import { toolGroups } from '../processing/index.js';
import { h } from './dom.js';
import { icon } from './icons.js';
import { commandItem } from './menu.js';
import { Tree } from './tree.js';

/** → パネルに入れる部品の一覧 */
export function buildToolboxPanel({ commands, project }) {
  const groups = toolGroups(), tree = new Tree('ツール', { opened: groups.map(([group]) => group), onSelect: () => sync() });

  const toolItem = ({ id, obstacle, words }) => {
    const { label, icon: name, hint } = commands.get(id), enabled = commands.isEnabled(id);
    const reason = enabled ? '' : obstacle?.(project) || (project.layers.length ? '使えるレイヤがありません' : 'データがありません');
    return {
      key: id, label: label.replace(/…$/, ''), icon: name, words: `${words ?? ''} ${hint ?? ''}`, disabled: !enabled,
      title: [label.replace(/…$/, ''), hint, reason && `【${reason}】`].filter(Boolean).join('\n'),
      run: () => commands.run(id), menu: () => [{ ...commandItem(commands, id), label: '実行', icon: 'run' }],
    };
  };
  let shown = '';
  const render = () => {
    const roots = groups.map(([group, tools]) => ({ key: group, label: group, icon: 'gear', children: tools.map(toolItem) }));
    const state = JSON.stringify(roots);
    if (state === shown) return;
    shown = state;
    tree.show(roots);
  };

  const search = h('input.tree-filter', { type: 'text', placeholder: '検索…', 'aria-label': 'ツールの検索', autocomplete: 'off', oninput: () => tree.search(search.value) });
  const run = h('button.tool.mini', { type: 'button', title: '選んだツールを実行', onclick: () => tree.chosen[0]?.run?.() }, icon('run'));
  const mini = (name, title, open) => h('button.tool.mini', { type: 'button', title, onclick: () => tree.openAll(open) }, icon(name));
  const sync = () => { const [item] = tree.chosen; run.disabled = !item?.run || !!item.disabled; };
  commands.on('refresh', () => { render(); sync(); });
  render();
  sync();
  return [h('div.panel-tools', {}, run, h('span.divider'), mini('expandAll', 'すべて展開', true), mini('collapseAll', 'すべて折りたたむ', false)), search, tree.node];
}
