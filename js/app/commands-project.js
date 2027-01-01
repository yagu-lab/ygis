/** コマンドの登録：プロジェクト・データの追加・設定・ヘルプ */
import { pickFiles } from '../io/open-files.js';
import { askCrs } from '../ui/dialogs.js';
import { showAbout, showHelp } from '../ui/help.js';
import { setMapCrs } from './layer-crs.js';
import { openSamples } from './open-samples.js';

export function registerProjectCommands(app) {
  const { project, view, commands, loader, session, history } = app;
  const hasLayers = () => project.layers.length > 0, hasMap = () => !!project.epsg;             // hasMap：座標のない表のほかにも、レイヤがあるか
  const add = (what) => async () => loader.open(await pickFiles(what));

  commands.register('newProject', { label: '新規プロジェクト', icon: 'newProject', enabled: hasLayers, run: () => session.create() });
  commands.register('openProject', { label: 'プロジェクトを開く…', icon: 'openProject', key: 'Ctrl+O', run: add('project') });
  commands.register('openRecent', { label: '前回のプロジェクトを開く', icon: 'openProject', enabled: () => !!session.recentName, run: () => session.openRecent() });
  commands.register('saveProject', { label: 'プロジェクト保存', icon: 'save', key: 'Ctrl+S', hint: 'レイヤの構成・見た目・視点を保存します（データ本体は含みません）', enabled: hasLayers, run: () => session.save() });
  commands.register('saveProjectAs', { label: '名前を付けてプロジェクト保存…', icon: 'saveAs', key: 'Ctrl+Shift+S', enabled: hasLayers, run: () => session.save(true) });
  commands.register('repair', { label: 'データソースの修復…', icon: 'repair', hint: '見つからない元ファイル（⚠ のレイヤ）を、まとめて探します', enabled: () => session.missing.length > 0, run: () => session.repair() });

  const { tools, zoomIn, zoomOut, pdfRange } = app.mapTools, using = (tool) => () => tools.isUsing(tool);
  commands.register('exportGeoPdf', { label: '地図をPDFにエクスポート（GeoPDF）', short: 'GeoPDF', icon: 'geoPdf', hint: '囲んだ範囲を、位置情報付きの PDF に保存します（2D のみ）',
    enabled: () => hasMap() && !view.is3d, checked: using(pdfRange), run: () => tools.toggle(pdfRange) });

  commands.register('addData', { label: 'データを追加…', icon: 'addData', key: 'Ctrl+L', hint: 'ラスタ（.tif）・シェイプファイル（.shp・.zip）・GeoJSON・KML／KMZ・CSV（複数可）', run: add('data') });
  commands.register('addVector', { label: 'ベクタレイヤを追加…', icon: 'addVector', hint: 'シェイプファイル（.shp・.zip）・GeoJSON・KML／KMZ', run: add('vector') });
  commands.register('addRaster', { label: 'ラスタレイヤを追加…', icon: 'addRaster', hint: 'DEM・DSM・DCM・SLOPE・空中写真などの GeoTIFF（.tif）', run: add('raster') });
  commands.register('addCsv', { label: 'CSVテキストレイヤを追加…', icon: 'addCsv', hint: '表（.csv・.tsv・.txt）を、点のレイヤか、座標のない表として加えます', run: async () => loader.open(await pickFiles('csv'), { asCsv: true }) });
  commands.register('addSamples', { label: 'サンプルデータ…', icon: 'raster', hint: 'DEM・DSM・DCM・SLOPE・林種区分図', run: () => openSamples(loader) });

  commands.register('setCrs', { label: '地図の座標系…', icon: 'crs', hint: '平面直角座標系の系番号と測地系を選びます（ラスタがあるときは変えられません）',
    enabled: () => !!project.epsg && !project.layers.some((l) => l.type === 'dem' || l.saved?.type === 'dem'), run: async () => {
      const epsg = await askCrs({ title: '地図の座標系', text: '地図の表示と計測に使う、平面直角座標系を選んでください。', epsg: project.epsg });
      if (epsg) setMapCrs(app, epsg);
    } });
  commands.register('toggleLabels', { label: 'ボタンの名前を表示', checked: () => app.toolbars.labels, run: () => app.toolbars.toggleLabels() });
  commands.register('resetPanels', { label: 'パネルとツールバーを初めの配置に戻す', icon: 'refresh', run: () => { app.docks.reset(); app.toolbars.reset(); } });
  commands.register('toggleToolbox', { label: 'ツールボックス', icon: 'gear', hint: '解析・変換ツールの一覧', checked: () => app.docks.isVisible('toolbox'), run: () => app.docks.toggle('toolbox') });
  commands.register('help', { label: '使い方', icon: 'help', run: showHelp });
  commands.register('about', { label: 'YGIS について', icon: 'info', run: showAbout });

  // ---- 地図の表示 ----
  commands.register('pan', { label: '地図を移動', icon: 'pan', hint: 'ドラッグで地図を動かします', enabled: hasMap, checked: () => tools.isUsing(tools.idle), run: () => tools.use(null) });
  commands.register('zoomInTool', { label: '拡大', icon: 'zoomIn', hint: 'クリックか、ドラッグで囲んで拡大します', enabled: hasMap, checked: using(zoomIn), run: () => tools.toggle(zoomIn) });
  commands.register('zoomOutTool', { label: '縮小', icon: 'zoomOut', hint: 'クリックした所を中心に縮小します', enabled: hasMap, checked: using(zoomOut), run: () => tools.toggle(zoomOut) });
  commands.register('zoomStepIn', { label: '1段階拡大', icon: 'zoomIn', key: '+', also: [';'], enabled: hasMap, run: () => view.zoomBy(1 / 1.5) });
  commands.register('zoomStepOut', { label: '1段階縮小', icon: 'zoomOut', key: '-', enabled: hasMap, run: () => view.zoomBy(1.5) });
  commands.register('zoomAll', { label: '全体表示', icon: 'zoomAll', key: '0', hint: '表示中のレイヤを、すべて収めます', enabled: hasMap, run: () => view.zoomToAll() });
  commands.register('zoomPrevious', { label: '直前の表示領域', icon: 'zoomPrevious', enabled: () => history.canBack, run: () => history.go(-1) });
  commands.register('zoomNext', { label: '次の表示領域', icon: 'zoomNext', enabled: () => history.canForward, run: () => history.go(1) });
  commands.register('toggle3d', { label: '2D ⇄ 3D 切り替え', icon: 'relief', key: '3', hint: '平面図と立体地形を切り替えます（DEM などのラスタが必要）', enabled: () => project.hasRelief, run: () => view.toggleMode() });
  commands.register('faceNorth', { label: '北を上に戻す', icon: 'north', enabled: () => view.is3d, run: () => view.faceNorth() });
}
