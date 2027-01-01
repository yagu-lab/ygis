/** ブラウザパネル：「お気に入り」のフォルダの中のファイルと、XYZ タイル（背景図）の接続先。ダブルクリックかドラッグで、地図に加える */
import { byName } from '../core/format.js';
import { explain } from '../core/problem.js';
import { getSetting, setSetting } from '../core/settings.js';
import { folders } from '../io/folders.js';
import { mainKind } from '../io/open-files.js';
import { askConnection, askPlace, NOT_ITSELF } from './dialogs.js';
import { h } from './dom.js';
import { allowFiles, hasFiles } from './drag-source.js';
import { icon } from './icons.js';
import { notify } from './messages.js';
import { Tree } from './tree.js';

const OPEN = 'browserTree';            // 開いている枝を覚えておく名前
const FAVORITES = 'favorites', TILES = 'tiles';
const ICONS = { dem: 'raster', geojson: 'geojson', kml: 'kml', csv: 'csv', zip: 'zip', project: 'project' };
const KIND_NAMES = { dem: 'ラスタ（GeoTIFF）', shp: 'シェイプファイル', geojson: 'GeoJSON', kml: 'KML／KMZ', csv: 'CSV（テキストレイヤ）', zip: 'ZIP（シェイプファイル一式など）', project: 'YGIS プロジェクト' };
const HIDDEN = /^[.$]|^(System Volume Information|lost\+found|__MACOSX)$/i;        // OS が使うフォルダは出さない
const GONE = 'フォルダが移動・削除されたか、外付けドライブがつながっていません。';

/** シェイプファイルの種類（点・線・面）を、先頭の数バイトから調べる → アイコンの名前 */
async function shapeIcon(handle) {
  const bytes = await (await handle.getFile()).slice(32, 36).arrayBuffer().catch(() => new ArrayBuffer(0));
  const type = bytes.byteLength === 4 ? new DataView(bytes).getInt32(0, true) % 10 : 0;
  return { 1: 'point', 8: 'point', 3: 'line', 5: 'polygon' }[type] ?? 'file';
}

/** context = { connections, loader }。→ パネルに入れる部品の一覧 */
export function buildBrowserPanel({ connections, loader }) {
  const tree = new Tree('ブラウザ', { opened: getSetting(OPEN, [FAVORITES, TILES]), onOpen: (keys) => setSetting(OPEN, keys), onSelect: () => sync() });

  /** フォルダの中身と、見つからない印（⚠）を、新しくする。key：枝の名前（省くと全部） */
  const refresh = (key) => { folders.check(); tree.refresh(key); };

  // ---- お気に入り ----
  const addFavorite = async (handle = null) => {
    if (!folders.canPick) { notify('info', 'このブラウザでは、フォルダを登録できません', 'Chrome か Edge で開くと使えます。'); return; }
    const place = handle ? null : await askPlace(), chosen = handle ?? (place === null ? null : await folders.pick(place));
    if (!chosen) return;
    const { key } = await folders.add(chosen);
    await tree.toggle({ key: FAVORITES, children: [] }, true);
    await tree.toggle(folderItem(chosen, key), true);
  };

  /** ファイルを読み込む（.shp は、同じフォルダの .dbf・.shx・.prj も自動でそろう） */
  const addFiles = async (handles, place = null) => {
    try {
      const entries = await Promise.all(handles.map(async (handle) => ({ handle, file: await handle.getFile() })));
      await loader.open(entries, { place });
    } catch (error) {
      notify('error', 'ファイルを開けませんでした', explain(error));
      refresh(FAVORITES);
    }
  };

  const fileItem = (handle, key) => {
    const kind = mainKind(handle.name), isProject = kind === 'project', open = () => addFiles([handle]);
    return {
      key, handle, label: handle.name, icon: kind === 'shp' ? shapeIcon(handle) : ICONS[kind], title: `${handle.name}\n${KIND_NAMES[kind]}`,
      run: open, drag: isProject ? null : (items) => (place) => addAll(items, place),
      menu: () => [{ label: isProject ? 'プロジェクトを開く' : 'レイヤに追加', icon: isProject ? 'openProject' : 'addData', run: isProject ? open : () => addAll(tree.chosen) }],
    };
  };

  const folderItem = (handle, key, favorite = null) => ({
    key, handle, label: handle.name, icon: 'folder', note: favorite?.missing ? '⚠' : favorite?.locked ? '🔒 開くときに許可' : '',
    title: favorite ? `${handle.name}\n${favorite.missing ? `⚠ ${GONE}` : 'お気に入りのフォルダ'}` : handle.name,
    /** フォルダの中身：フォルダ、ファイルの順。asked：人が開いたときか（許可の画面や、開けなかったお知らせを出してよいか） */
    children: async (asked) => {
      try {
        if (!await folders.unlock(handle, asked)) return null;
        const inside = [];
        for await (const child of handle.values()) if (!HIDDEN.test(child.name) && (child.kind === 'directory' || mainKind(child.name))) inside.push(child);
        folders.mark(handle, false);
        const list = inside.sort((a, b) => (a.kind !== b.kind ? (a.kind === 'directory' ? -1 : 1) : byName(a.name, b.name)));
        return list.length ? list.map((child) => (child.kind === 'directory' ? folderItem : fileItem)(child, `${key}/${child.name}`)) : [{ key: `${key}/`, label: '（開けるファイルはありません）', icon: 'blank', disabled: true }];
      } catch {
        folders.mark(handle, true);
        if (asked) notify('warning', `「${handle.name}」を開けませんでした`, [GONE, favorite && '使わないときは、右クリック →「お気に入りから外す」で消せます。']);
        return null;
      }
    },
    menu: () => [
      { label: '更新', icon: 'refresh', run: () => refresh(key) },
      favorite ? { label: 'お気に入りから外す', icon: 'trash', run: () => folders.remove(favorite) } : { label: 'お気に入りに追加', icon: 'addStar', run: () => addFavorite(handle) },
    ],
  });

  // ---- 背景図 ----
  const edit = async (connection) => {
    const after = await askConnection(connection);
    if (after) connections.put(connection, after);
  };
  const tileItem = (connection, index) => ({
    key: `${TILES}/${index}`, connection, label: connection.name, icon: 'globe', title: connection.url,
    run: () => loader.addTiles(connection), drag: (items) => (place) => addAll(items, place),
    menu: () => [
      { label: 'レイヤに追加', icon: 'addTiles', run: () => addAll(tree.chosen) }, null,
      { label: '接続の編集…', icon: 'rename', run: () => edit(connection) }, { label: '接続の削除', icon: 'trash', run: () => connections.remove(connection) },
    ],
  });

  /** 選んだもの（ファイルと接続先）を、まとめて加える */
  const addAll = async (items, place = null) => {
    const files = items.filter((item) => item.handle?.kind === 'file').map((item) => item.handle);
    if (files.length) await addFiles(files, place);
    for (const { connection } of items) if (connection) await loader.addTiles(connection, place);
  };

  const roots = () => [
    { key: FAVORITES, label: 'お気に入り', icon: 'star', title: 'よく使うフォルダ',
      children: [...folders.list.map((item) => folderItem(item.handle, item.key, item)), {
        key: `${FAVORITES}/`, label: folders.canPick ? 'フォルダを追加…' : 'Chrome か Edge で使えます', icon: folders.canPick ? 'addStar' : 'blank', disabled: !folders.canPick,
        title: 'フォルダを、このパネルにドロップしても登録できます', run: () => addFavorite(),
      }],
      menu: () => [{ label: 'お気に入りフォルダを追加…', icon: 'addStar', disabled: !folders.canPick, run: () => addFavorite() }] },
    { key: TILES, label: 'XYZ タイル', icon: 'globe', title: '背景図の接続先', children: connections.list.map(tileItem),
      menu: () => [{ label: '新しい接続…', icon: 'plus', run: () => edit(null) }, { label: '初めの接続を戻す', icon: 'refresh', run: () => connections.restorePresets() }] },
  ];

  // ---- 上のボタンの列 ----
  const tool = (name, title, run) => h('button.tool.mini', { type: 'button', title, onclick: run }, icon(name));
  const add = tool('addData', '選んだものをレイヤに追加', () => addAll(tree.chosen));
  const filter = h('input.tree-filter', { type: 'text', placeholder: '名前で絞り込む（開いたフォルダの中だけ）', 'aria-label': '名前で絞り込む', hidden: true, autocomplete: 'off', oninput: () => tree.search(filter.value) });
  const funnel = tool('filter', '名前で絞り込む', () => {
    filter.hidden = !filter.hidden;
    funnel.setAttribute('aria-pressed', String(!filter.hidden));
    if (filter.hidden) { filter.value = ''; tree.search(''); } else filter.focus();
  });
  const sync = () => { add.disabled = !tree.chosen.some((item) => item.connection || (item.handle?.kind === 'file' && mainKind(item.handle.name) !== 'project')); };
  const render = () => { tree.show(roots()); sync(); };

  /** Finder やエクスプローラーから、フォルダをこのパネルに落としたら、お気に入りに登録する（ファイルなら、ふつうに開く） */
  const takeFolders = (ev) => {
    const items = [...ev.dataTransfer.items].filter((item) => item.kind === 'file');
    if (!items.length || !items[0].getAsFileSystemHandle) return;
    ev.preventDefault();
    ev.stopPropagation();
    Promise.all(items.map((item) => item.getAsFileSystemHandle().catch(() => null))).then(async (handles) => {
      const files = handles.filter((handle) => handle?.kind === 'file');
      for (const handle of handles) if (handle?.kind === 'directory') await addFavorite(handle);
      if (files.length) await loader.open(await Promise.all(files.map(async (handle) => ({ handle, file: await handle.getFile() }))));
      if (handles.includes(null)) notify('warning', 'このフォルダは登録できません', NOT_ITSELF);
    });
  };

  connections.on('change', render);
  folders.on('change', render);
  render();
  folders.load();
  const tools = h('div.panel-tools', {}, add, tool('refresh', '更新', () => refresh()), tool('addStar', 'お気に入りフォルダを追加…', () => addFavorite()), funnel, tool('collapseAll', 'すべて折りたたむ', () => tree.openAll(false)),
    h('span.divider'), tool('addTiles', '新しい XYZ 接続…', () => edit(null)));
  const note = h('p.tree-drop-note', { hidden: true }, 'フォルダは「お気に入り」に登録、ファイルは地図に追加');
  for (const node of [tools, tree.node]) {
    node.addEventListener('dragover', (ev) => { if (hasFiles(ev)) { allowFiles(ev); note.hidden = false; } });
    node.addEventListener('dragleave', () => { note.hidden = true; });
    node.addEventListener('drop', (ev) => { note.hidden = true; takeFolders(ev); });
  }
  return [tools, filter, tree.node, note];
}
