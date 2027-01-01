/** YGIS の起動：部品を組み立てる */
import { registerEditCommands } from './app/commands-edit.js';
import { registerHydrologyCommands } from './app/commands-hydrology.js';
import { registerLayerCommands } from './app/commands-layer.js';
import { registerLayoutCommands } from './app/commands-layout.js';
import { registerProjectCommands } from './app/commands-project.js';
import { Digitizing } from './app/digitizing.js';
import { Editor } from './app/editor.js';
import { exportGeoPdf } from './app/export-geopdf.js';
import { Hydrology } from './app/hydrology.js';
import { Loader } from './app/loader.js';
import { createMapTools } from './app/map-tools.js';
import { layerItems, layoutItems, MAP_ONLY, menuBarOf, TOOLBAR_ROWS, toolbarsOf, VISIBILITY_MENU } from './app/menus.js';
import { registerToolCommands, runTool } from './app/run-tool.js';
import { Session } from './app/session.js';
import { StreamPreview } from './app/stream-preview.js';
import { WaterFlow } from './app/water-flow.js';
import { Commands } from './core/commands.js';
import { Connections } from './core/connections.js';
import { explain } from './core/problem.js';
import { Project } from './core/project.js';
import { Selection } from './core/selection.js';
import { countStart } from './core/usage.js';
import { droppedFiles } from './io/open-files.js';
import { Labels } from './map/labels.js';
import { MapView } from './map/map-view.js';
import { markFound, markSelection } from './map/mark-styles.js';
import { attachNavigation } from './map/navigation.js';
import { ViewHistory } from './map/view-history.js';
import { keepTool, streamsTool } from './processing/hydrology.js';
import { lookInto } from './processing/raster-job.js';
import { warpRaster } from './processing/warp-raster.js';
import { Book } from './sheet/book.js';
import { AttributeTable } from './ui/attribute-table.js';
import { buildBrowserPanel } from './ui/browser-panel.js';
import { Docks } from './ui/docks.js';
import { $ } from './ui/dom.js';
import { hasFiles, hasSource, takeSource } from './ui/drag-source.js';
import { buildHydrologyPanel } from './ui/hydrology-panel.js';
import { icon } from './ui/icons.js';
import { buildLayerPanel } from './ui/layer-panel.js';
import { LayoutView } from './ui/layout-view.js';
import { buildMapOverlay } from './ui/map-overlay.js';
import { buildEditingMark, buildMapCards } from './ui/map-cards.js';
import { buildMenuBar, onContextMenu } from './ui/menu.js';
import { notify } from './ui/messages.js';
import { buildPartsPanel } from './ui/parts-panel.js';
import { buildPlaceTabs } from './ui/place-tabs.js';
import { ProfilePanel } from './ui/profile-panel.js';
import { buildPropertyPanel } from './ui/property-panel.js';
import { Results } from './ui/results.js';
import { buildStatusBar } from './ui/status-bar.js';
import { Toolbars } from './ui/toolbar.js';
import { buildToolboxPanel } from './ui/toolbox-panel.js';

function start() {
  const project = new Project(), commands = new Commands(), connections = new Connections();
  const view = new MapView($('map'), project), selection = new Selection(project), editor = new Editor(project, selection), history = new ViewHistory(project, view);
  const results = new Results(project, view, selection), status = buildStatusBar(project, view), book = new Book(), { sheet } = book;
  const loader = new Loader(project, view, status), session = new Session({ project, view, loader, measuring: results, editor, book });
  loader.openProject = (entry, extras) => session.open(entry, extras);

  /** 時間のかかる作業を、進み具合と「中止」ボタンを出しながら行う。失敗と中止は、お知らせに出す。still：途中でレイヤや見た目が変わらないように、ほかの操作を止めておくか（「中止」は押せる） */
  let working = null;
  const lock = (on) => [document.querySelector('header'), $('main')].forEach((part) => { part.inert = on; });
  const begin = async (failure, work, still = false) => {
    const own = working = new AbortController();
    lock(still);
    try {
      await work({ onProgress: (text, ratio) => status.setProgress({ text, ratio }), signal: own.signal });
    } catch (error) {
      if (error.name === 'AbortError') { notify('info', '中止しました'); return; }
      notify('error', failure, explain(error));
    } finally {
      if (working === own) {                 // 途中で、次の作業に替わっていれば、そちらの表示を残す
        working = null;
        lock(false);
        status.setProgress(null);
      }
    }
  };
  $('progressCancel').onclick = () => { loader.abort(); working?.abort(new DOMException('中止しました', 'AbortError')); };

  /** いろいろな部品から使うものを、まとめて渡すための入れ物 */
  const app = { project, view, commands, connections, selection, editor, results, status, loader, session, history, begin, book, sheet, labels: new Labels(view, project), hydrology: new Hydrology(project, selection, begin) };
  loader.openWarp = async (jobs) => {
    let layers;
    await begin('ファイルを確認できませんでした', async (progress) => { layers = await lookInto(jobs, progress); });
    if (layers) await runTool(warpRaster, app, { raster: layers });
  };
  const showProfile = (line, name) => { app.docks.show('profile'); app.profile.show(line, name); };
  app.digitizing = new Digitizing(editor, selection);
  app.waterFlow = new WaterFlow(app);
  app.streams = new StreamPreview({ project, view, hydrology: app.hydrology, keep: (found) => runTool(streamsTool(project, found), app) });
  app.mapTools = createMapTools({ project, view, selection, editor, results, digitizing: app.digitizing }, {
    showProfile, savePdf: (extent) => exportGeoPdf(extent, app),
    forBasin: { hydrology: app.hydrology, labels: app.labels, keepBasins: (basins) => runTool(keepTool(app.hydrology, project, basins), app) },
  });
  registerCommands(app);
  const { tools, profile: profileTool } = app.mapTools;
  const table = app.table = new AttributeTable(app), profile = app.profile = new ProfilePanel(project, view, results, () => tools.use(profileTool));
  const paper = app.paper = new LayoutView({ view, labels: app.labels, project }, book);

  // パネル
  const properties = app.properties = buildPropertyPanel({ project, view, results, commands, loader, paper });
  const docks = app.docks = new Docks($('main'), $('center'));
  docks.define('layers', { title: 'レイヤ', home: 'left', body: buildLayerPanel({ project, commands, editor, loader, layerMenu: () => layerItems(app), visibilityMenu: VISIBILITY_MENU }) });
  docks.define('parts', { title: 'パーツ一覧', home: 'left', place: 'layout', body: buildPartsPanel(sheet) });
  docks.define('browser', { title: 'ブラウザ', home: 'right', body: buildBrowserPanel({ connections, loader }) });
  docks.define('toolbox', { title: 'プロセッシングツールボックス', home: 'right', body: buildToolboxPanel({ commands, project }) });
  docks.define('properties', { title: 'プロパティ', home: 'right', body: properties.node });
  docks.define('hydrology', { title: '水流・集水域解析', home: 'right', beside: 'properties', body: buildHydrologyPanel(app) });
  docks.define('table', { title: '属性テーブル', home: 'bottom', starts: false, body: table.node });
  docks.define('profile', { title: '断面図', home: 'bottom', starts: false, body: profile.node, onClose: () => profile.clear() });
  table.onTitle = (title) => docks.setTitle('table', title);
  docks.setTitle('table', table.title);
  docks.open();
  results.on('found', () => docks.show('properties'));

  // メニュー・ツールバー・地図のまわり
  buildMenuBar($('menubar'), commands, menuBarOf(app));
  const toolbars = app.toolbars = new Toolbars($('toolbars'), commands, toolbarsOf(app), TOOLBAR_ROWS);
  onContextMenu(document.querySelector('header'), () => layoutItems(app));
  buildModeSwitch(view, commands);
  app.places = buildPlaceTabs($('places'), app);
  followPlace(app);
  buildMapCards(app);
  buildEditingMark(editor);
  buildMapOverlay(project, view);
  $('welcomeSample').onclick = () => commands.run('addSamples');
  acceptDrops((entries) => loader.open(entries));
  showProjectName(project, session);
  $('stCrs').onclick = () => {
    if (commands.isEnabled('setCrs')) commands.run('setCrs');
    else if (project.epsg) notify('info', '地図の座標系は変えられません', 'ラスタの座標系に合わせています。');
  };

  const navigation = attachNavigation(view, { onCursor: status.setCursor, tool: () => tools.current });
  const showTool = () => { navigation.refresh(); status.setHint(tools.current.hint, !!tools.current.band); };
  tools.on('change', showTool);
  view.on('mode', showTool);
  view.on('mode', () => { if (!view.is3d) project.layTreesDown(); });
  view.on('flattened', () => { if (project.layers.length) notify('info', '2D に戻りました', '3D で表示するラスタがなくなったためです。'); });
  showTool();
  selection.on('change', () => markSelection(view, selection));
  const showFound = () => markFound(view, tools.isUsing(app.mapTools.identify) ? results.found : null);       // 赤い印は、「地物情報」を使っている間だけ
  results.on('found', showFound);
  results.on('change', showFound);
  tools.on('change', showFound);
  project.on('style', (node) => {
    if (node === selection.layer) markSelection(view, selection);
    if (node === results.found?.layer) showFound();
  });

  commands.bindKeys(document, (ev) => (paper.isOpen ? paper : tools).key(ev));
  for (const [source, ...types] of [[project, 'layers', 'selection', 'style', 'data', 'crs', 'ground'], [selection, 'change'], [editor, 'change'], [tools, 'change'], [docks, 'change'], [toolbars, 'change'], [history, 'change'], [app.hydrology, 'change'], [app.streams, 'change'], [view, 'mode'], [sheet, 'change', 'select'], [book, 'change'], [paper, 'active']]) {
    types.forEach((type) => source.on(type, () => commands.refresh()));
  }
  commands.refresh();
  countStart();
  window.launchQueue?.setConsumer(({ files: [file] }) => { if (file) session.openHandle(file); });      // アプリとして入れてあるとき、ダブルクリックされた .ygis（manifest.json の file_handlers。1つずつ、新しい窓で開く）
}

function registerCommands(app) {
  registerProjectCommands(app);
  registerLayerCommands(app);
  registerEditCommands(app);
  registerHydrologyCommands(app);
  registerToolCommands(app);
  registerLayoutCommands(app);
  app.commands.limit('map', MAP_ONLY);
}

/** ツールバーの右の [2D ⇄ 3D] ボタン */
function buildModeSwitch(view, commands) {
  const button = $('modeSwitch');
  button.title = commands.tooltip('toggle3d');
  button.querySelector('.swap').append(icon('swap'));
  button.onclick = () => commands.run('toggle3d');
  const show = () => {
    button.disabled = !commands.isEnabled('toggle3d');
    button.dataset.mode = view.mode;
    button.setAttribute('aria-label', view.is3d ? '2D 平面図に切り替え' : '3D 立体に切り替え');
  };
  commands.on('refresh', show);
  show();
}

/** 「マップ」と「レイアウト」が替わったら、ツールバー・パネル・使えるコマンド・ステータスバーも替える */
function followPlace({ paper, sheet, commands, toolbars, status, docks, properties, mapTools: { tools } }) {
  const showHint = () => status.setPaper(paper.isOpen ? { hint: paper.hint, name: `印刷レイアウト　${sheet.name}` } : null);
  const show = () => {
    document.body.classList.toggle('on-layout', paper.isOpen);
    commands.place = paper.isOpen ? 'layout' : 'map';
    toolbars.setPlace(commands.place);
    docks.setPlace(commands.place);
    commands.refresh();
    showHint();
  };
  const showParts = () => docks.show('properties');
  paper.on('place', () => { show(); if (paper.isOpen && matchMedia('(min-width: 761px)').matches) showParts(); });      // 狭い画面では、パネルが用紙を隠すので、開かない
  paper.on('details', () => { properties.show('part'); showParts(); });
  paper.on('active', showHint);
  sheet.on('change', showHint);
  tools.on('change', () => { if (tools.current !== tools.idle) paper.hide(); });       // 地図の道具を使い始めたら（断面図の線を描くなど）、マップに戻る
  show();
}

/** プロジェクトの名前（保存していない変更があれば * を付ける）を、メニューの行と、ブラウザのタブに出す */
function showProjectName(project, session) {
  const title = document.title;
  const show = () => {
    const name = `${session.dirty ? '*' : ''}${session.name}`;
    $('projectName').textContent = project.layers.length ? name : '';
    document.title = project.layers.length ? `${name} — YGIS` : title;
  };
  session.on('change', show);
  project.on('layers', show);
}

/** ファイルを画面のどこに落としても読み込めるようにする（レイヤパネルの上なら、落とした位置に入る。js/ui/layer-panel.js）。ブラウザパネルのファイルや背景図は、地図に落としても加えられる */
function acceptDrops(open) {
  for (const type of ['dragenter', 'dragover']) {       // 部品の境目を越えたとき（dragenter）にも答えないと、カーソルの「＋」が途切れる
    window.addEventListener(type, (ev) => {
      if (!hasFiles(ev)) return;
      ev.preventDefault();
      ev.dataTransfer.dropEffect = 'copy';
    }, true);
  }
  window.addEventListener('drop', async (ev) => {
    if (!hasFiles(ev)) return;
    ev.preventDefault();
    open(await droppedFiles(ev.dataTransfer));
  });
  $('map').addEventListener('dragover', (ev) => { if (hasSource(ev)) ev.preventDefault(); });
  $('map').addEventListener('drop', (ev) => { if (hasSource(ev)) takeSource(ev); });
}

$('version').textContent = `Ver.${self.YGIS_VERSION}`;
try {
  start();
} catch (error) {
  if (!/webgl/i.test(error.message)) throw error;       // js/boot.js が受け取る
  console.error(error);
  $('fatal').hidden = false;
  $('fatalText').textContent = 'このブラウザでは、地形の描画に必要な機能（WebGL2）が使えません。最新の Chrome か Edge で開いてください。';
}
navigator.serviceWorker?.register('./sw.js?4', { updateViaCache: 'none' }).catch((error) => console.warn('オフライン用の準備ができませんでした', error));
