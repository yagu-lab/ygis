/**
 * レイヤパネル：レイヤとグループを、1つ1行の木で表示し、表示の切替と並べ替えを扱う。ブラウザパネルや、Finder・エクスプローラーからのドロップも、落とした位置に受ける。
 *  行は、Ctrl（Mac は ⌘）と Shift で、いくつも選べる（project.picked）。チェックとドラッグは、選んでいるものすべてに働く。
 *  行に出すのは名前と小さな印だけ。詳しい内容や見た目の設定は、「プロパティ」パネル・レイヤプロパティ・右クリックにある。凡例のあるもの（ラスタと、「カテゴリ色」の点・線・面）は、行の左の ▸ で凡例を開ける。
 */
import { num } from '../core/format.js';
import { droppedFiles } from '../io/open-files.js';
import { h } from './dom.js';
import { allowFiles, hasFiles, hasSource, takeSource } from './drag-source.js';
import { icon } from './icons.js';
import { rasterLegend, vectorLegend } from './legend.js';
import { menuItems, onContextMenu, opensMenu } from './menu.js';
import { iconButton } from './toolbar.js';

const DRAG_TYPE = 'application/x-ygis-layer';
/** レイヤの印：ラスタは、種類によらず同じます目の絵。点・線・面は、図形の名前のアイコンを、そのまま使う */
const LAYER_ICONS = { dem: 'raster', photo: 'raster', table: 'table', tile: 'globe', flow: 'flow', missing: 'warning', group: 'folder' };
const EDGE = 0.28;                     // グループの行の上下、この割合に落としたら外側（真ん中なら中）に入れる

/** layerMenu() → 選択中のものの、右クリックのメニュー、visibilityMenu：「表示の管理」の一覧 → パネルに入れる部品の一覧 */
export function buildLayerPanel({ project, commands, editor, loader, layerMenu, visibilityMenu }) {
  const host = h('ul.layers', { role: 'tree' });
  const rows = new Map();              // レイヤ・グループ → { node, sync }
  let dragged = [];                    // ドラッグ中のレイヤ・グループ
  let anchor = null;                   // Shift でまとめて選ぶときの、始まり

  const branch = (nodes) => nodes.map((node) => {
    const row = rowOf(node);
    rows.set(node, row);
    if (node.type === 'group') row.node.append(h('ul.group-children', { role: 'group' }, node.children.length ? branch(node.children) : h('li.group-empty', {}, 'レイヤをここへドラッグ')));
    row.sync();
    return row.node;
  });

  const rebuild = () => {
    const { scrollTop } = host;
    rows.clear();
    host.replaceChildren(...branch(project.root.children));
    host.scrollTop = scrollTop;
    if (!rows.has(anchor)) anchor = null;                // 消したレイヤを、覚えたままにしない（中のデータが、メモリに残るため）
    syncSelection();
  };

  const syncSelection = () => rows.forEach(({ node }, item) => {
    const isPicked = project.picked.includes(item);
    node.classList.toggle('selected', isPicked);
    node.classList.toggle('active', isPicked && item === project.selected && project.picked.length > 1);
    node.setAttribute('aria-selected', String(isPicked));
  });

  /** たたんだグループの中にない、見えている行か */
  const isSeen = (item) => { for (let { parent } = item; parent; { parent } = parent) if (!parent.expanded) return false; return true; };
  /** 行をクリックしたときの選び方：Shift は始まりの行からここまで、Ctrl（Mac は ⌘）は1つずつ加える・外す */
  const pick = (item, { shiftKey, ctrlKey, metaKey }) => {
    const { picked } = project, seen = [...rows.keys()].filter(isSeen), start = seen.indexOf(anchor);
    if (shiftKey && start >= 0) {
      const [from, to] = [start, seen.indexOf(item)].sort((a, b) => a - b), range = seen.slice(from, to + 1);
      project.select(item, ctrlKey || metaKey ? [...new Set([...picked, ...range])] : range);
      return;
    }
    anchor = item;
    if (!ctrlKey && !metaKey) { project.select(item); return; }
    const isPicked = picked.includes(item), next = isPicked ? picked.filter((other) => other !== item) : [...picked, item];
    project.select(isPicked && item === project.selected ? next.at(-1) ?? null : isPicked ? project.selected : item, next);
  };
  /** 行の中の部品や右クリックを使うとき：選んでいるものの1つなら、選んだまま。違えば、それだけを選ぶ */
  const keepOrSelect = (item) => { if (!project.picked.includes(item)) project.select(item); };

  const accepts = (ev) => hasFiles(ev) || hasSource(ev) || ev.dataTransfer.types.includes(DRAG_TYPE);
  const allow = (ev) => { if (hasFiles(ev)) allowFiles(ev); else ev.preventDefault(); };
  /** 落とされたものを、place = { parent, index } に入れる */
  const drop = (ev, place) => {
    ev.stopPropagation();
    if (hasSource(ev)) { takeSource(ev, place); return; }
    ev.preventDefault();
    if (hasFiles(ev)) { droppedFiles(ev.dataTransfer).then((entries) => loader.open(entries, { place })); return; }
    if (dragged.length) project.move(dragged, place.parent, place.index);
    dragged = [];
  };

  function rowOf(item) {
    const isGroup = item.type === 'group', legendOf = { dem: rasterLegend, vector: vectorLegend }[item.type], legend = legendOf ? h('div') : null;
    const toggle = isGroup || legend ? h('button.twisty', {
      type: 'button', title: '展開・折りたたみ',
      onclick: () => { item.expanded = !item.expanded; sync(); },
    }, icon('chevron')) : h('span.twisty');
    const check = h('input', { type: 'checkbox', title: '表示・非表示', onchange: () => project.setDisplay(project.picked.includes(item) ? project.picked : item, { visible: check.checked }) });
    if (item.type === 'table') check.style.visibility = 'hidden';          // 表は、地図に出ない
    const act = (id, name) => h('button.icon-button', {
      type: 'button', title: commands.get(id).label,
      onclick: () => { project.select(item); commands.run(id); },
    }, icon(name));
    const mark = h('span.layer-mark', {}, icon(LAYER_ICONS[item.type] ?? item.geometry)), state = h('span.layer-state');
    const zoom = ['tile', 'flow'].includes(item.type) ? null : item.type === 'missing' ? act('repairLayer', 'repair') : item.type === 'table' ? act('openTable', 'table') : act('zoomLayer', 'zoomLayer');
    const guess = h('button.crs-guess', { type: 'button', title: 'YGIS が仮に決めた座標系です（クリックで選び直し）', onclick: () => { project.select(item); commands.run('layerCrs'); } }, '?');
    const name = h('span.layer-name'), title = h('div.layer-title', { draggable: true }, toggle, check, mark, name, guess, state, zoom);
    const node = h('li.layer', { role: 'treeitem' }, title, legend);
    if (isGroup) node.classList.add('group');

    const sync = () => {
      const trouble = item.reason ?? item.trouble, editing = editor.isEditing(item), role = item.kind === 'dem' ? '3D と計測の地面に使用中' : project.trees.includes(item) ? '森の立体化：ON' : '';
      node.classList.toggle('collapsed', !item.expanded);
      node.classList.toggle('hidden-layer', !item.shown);
      node.classList.toggle('missing-layer', item.type === 'missing');
      node.setAttribute('aria-expanded', String(item.expanded));
      name.textContent = item.style?.count ? `${item.name} [${num(item.features.length)}]` : item.name;
      check.checked = item.visible;
      guess.hidden = !(item.type === 'vector' && item.data.crsAssumed);
      state.replaceChildren(...(trouble && item.type !== 'missing' ? [icon('warning')] : []), ...(editing ? [icon('edit'), item.data.dirty ? '＊' : ''] : []));
      title.title = [isGroup ? `${item.name}（${item.layers.length} レイヤ）` : item.fileName, trouble && `⚠ ${trouble}`, role, editing && `編集中${item.data.dirty ? '（未保存の変更あり）' : ''}`].filter(Boolean).join('\n');
      if (item.type === 'vector') {
        mark.style.color = item.categories ? '' : item.colorOf();
        zoom.hidden = !item.extent;            // 新しいレイヤは、描くまで範囲がない
      }
      if (!legend) return;
      const list = legendOf(item);
      legend.replaceChildren(...(list ? [list] : []));
      toggle.disabled = !list;                 // 凡例のない「単一色」では、▸ を出さない
    };

    title.addEventListener('click', (ev) => { if (ev.target.closest('button, input')) keepOrSelect(item); else pick(item, ev); });
    title.addEventListener('dblclick', (ev) => {
      if (ev.target.closest('button, input')) return;
      if (isGroup) toggle.click();
      else commands.run({ missing: 'repairLayer', table: 'openTable' }[item.type] ?? 'layerProperties');
    });
    onContextMenu(title, () => { keepOrSelect(item); return layerMenu(); });

    // 並べ替え：行の上半分に落とすと上へ、下半分なら下へ。グループの真ん中と、空のグループの「レイヤをここへドラッグ」なら、その中へ入れる
    const zoneOf = (ev) => {
      const box = title.getBoundingClientRect(), t = (ev.clientY - box.top) / box.height;
      if (!isGroup) return t < 0.5 ? 'above' : 'below';
      if (!title.contains(ev.target)) return 'inside';
      return t < EDGE ? 'above' : t > 1 - EDGE && (!item.expanded || !item.children.length) ? 'below' : 'inside';
    };
    const clear = () => node.classList.remove('drop-above', 'drop-below', 'drop-inside');
    title.addEventListener('dragstart', (ev) => {
      dragged = project.picked.includes(item) ? project.chosen : [item];
      ev.dataTransfer.setData(DRAG_TYPE, item.name);
      ev.dataTransfer.effectAllowed = 'move';
      if (dragged.length < 2) return;
      const badge = h('div.drag-badge', {}, `${dragged.length} 個を移動`);          // 行の絵の代わりに、数を見せる
      document.body.append(badge);
      ev.dataTransfer.setDragImage(badge, -12, -4);
      setTimeout(() => badge.remove());
    });
    title.addEventListener('dragend', () => { dragged = []; });
    node.addEventListener('dragover', (ev) => {
      if (!accepts(ev)) return;
      ev.stopPropagation();
      clear();
      if (dragged.some((node) => node.type === 'group' && node.holds(item))) return;      // グループを、自分の中には入れられない
      allow(ev);
      node.classList.add(`drop-${zoneOf(ev)}`);
    });
    node.addEventListener('dragleave', clear);
    node.addEventListener('drop', (ev) => {
      if (!accepts(ev)) return;
      clear();
      const zone = zoneOf(ev), { parent } = item;
      drop(ev, zone === 'inside' ? { parent: item, index: 0 } : { parent, index: parent.children.indexOf(item) + (zone === 'below' ? 1 : 0) });
    });
    return { node, sync };
  }

  // 一覧の下の空いている所に落としたら、一番下に入れる
  const markEnd = (on) => host.lastElementChild?.classList.toggle('drop-below', on);
  host.addEventListener('dragover', (ev) => {
    if (!accepts(ev)) return;
    ev.stopPropagation();
    allow(ev);
    markEnd(true);
  });
  host.addEventListener('dragleave', () => markEnd(false));
  host.addEventListener('drop', (ev) => {
    if (!accepts(ev)) return;
    markEnd(false);
    drop(ev, { parent: project.root, index: project.root.children.length });
  });
  onContextMenu(host, () => menuItems(commands, ['addData', 'addGroup', null, 'expandAll', 'collapseAll']));

  project.on('layers', rebuild);
  project.on('style', (item) => rows.get(item)?.sync());
  for (const [source, type] of [[project, 'data'], [project, 'ground'], [editor, 'change']]) source.on(type, () => rows.forEach((row, item) => { if (item.data) row.sync(); }));
  project.on('selection', () => {
    if (project.picked.length < 2) anchor = project.selected;
    syncSelection();
    rows.get(project.selected)?.node.firstChild.scrollIntoView({ block: 'nearest' });
  });
  rebuild();
  const visibility = opensMenu(h('button.tool.mini', { type: 'button', title: '表示の管理' }, icon('eye'), h('span.tool-arrow', {}, '▾')), () => menuItems(commands, visibilityMenu));
  return [h('div.panel-tools', {}, iconButton(commands, 'showStyle'), iconButton(commands, 'addGroup'), visibility, h('span.divider'), iconButton(commands, 'expandAll'), iconButton(commands, 'collapseAll'), h('span.divider'), iconButton(commands, 'removeLayer')), host];
}
