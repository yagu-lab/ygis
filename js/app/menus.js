/**
 * メニュー・ツールバー・右クリックの並び。並びを変えるときは、ここだけを書き換える。
 *  文字列はコマンドの名前（commands-*.js で登録したもの）、null は区切り線。そのほかの書き方は js/ui/menu.js
 */
import { isDrawn } from '../layers/layer-node.js';
import { toolGroups } from '../processing/index.js';
import { menuItems } from '../ui/menu.js';
import { scaleField, scaleItems } from '../ui/scale-field.js';
import { coordinateItems, kindItems, modeItems, opacityItems } from './choices.js';

/** 編集中の地物の形を変える道具 */
const ADVANCED = ['moveFeatures', 'rotateFeatures', 'addRing', 'fillRing', 'deleteRing', 'splitFeatures', 'mergeFeatures'];

/** 「マップ」のタブだけで使うコマンド（2D・3D の地図を動かす・選ぶ・描く・測るもの） */
export const MAP_ONLY = [
  'pan', 'zoomInTool', 'zoomOutTool', 'zoomStepIn', 'zoomStepOut', 'zoomAll', 'zoomSelection', 'zoomLayer', 'zoomNative', 'zoomPrevious', 'zoomNext', 'toggle3d', 'faceNorth', 'stretchView',
  'identify', 'select', 'selectAll', 'selectInvert', 'clearSelection', 'searchValues', 'searchPlaces', 'measure', 'measureLine', 'measureArea', 'profile', 'exportGeoPdf',
  'basinTool', 'newLayer', 'draw', 'vertices', ...ADVANCED, 'cutFeatures', 'copyFeatures', 'pasteFeatures', 'deleteFeatures', 'undo', 'redo',
];

/** 印刷レイアウトの、用紙の大きさと向き・加えられるパーツ・重なりの順 */
const PAPER_SIZES = ['paperA4Tall', 'paperA4Wide', 'paperA3Tall', 'paperA3Wide'];
const ADDED_PARTS = ['addMapFrame', 'addNorth', 'addScaleBar', 'addLegend', 'addText', 'addPolygon', 'addCredit'];
const RAISES = ['raisePart', 'lowerPart', null, 'topPart', 'bottomPart'];

/** レイアウトのツールバーに置く、マップフレームの縮尺の欄。» の中では、よく使う縮尺の一覧になる */
function layoutScale({ sheet, paper }) {
  const { node, sync } = scaleField(paper);
  sheet.on('change', sync);
  sheet.on('select', sync);
  return { node, item: { label: 'マップフレームの縮尺', icon: 'mapFrame', items: () => scaleItems(paper) } };
}

/** ツールバーの初めの並び：画面ごとに、[1段目, 2段目]。1段目は、開く・見る・調べる（レイアウトでは、用紙・地図・出力）、2段目は、加える・描く・直すもの */
export const TOOLBAR_ROWS = {
  map: [['project', 'print', 'geopdf', 'navigation', 'attributes', 'search', 'analysis'], ['sources', 'digitizing', 'advanced']],
  layout: [['project', 'paper', 'mapFrame', 'output'], ['parts', 'arrange']],
};

/** ツールバーの組。QGIS と同じ考え方で、仕事ごとにまとめる */
export const toolbarsOf = (app) => [
  { id: 'project', title: 'プロジェクトツールバー', buttons: ['newProject', 'openProject', 'saveProject'] },
  { id: 'print', title: '印刷ツールバー', buttons: ['showLayout'] },
  { id: 'navigation', title: '地図ナビゲーションツールバー', buttons: ['pan', 'zoomInTool', 'zoomOutTool', 'zoomAll', 'zoomSelection', 'zoomLayer', 'zoomPrevious', 'zoomNext'] },
  { id: 'attributes', title: '属性ツールバー', buttons: ['identify', { id: 'select', menu: ['select', null, 'selectAll', 'selectInvert'] }, 'clearSelection', 'openTable', { id: 'measure', menu: ['measureLine', 'measureArea'] }] },
  { id: 'search', title: '検索ツールバー', buttons: ['searchValues', 'searchPlaces'] },
  { id: 'sources', title: 'データソースツールバー', buttons: ['addVector', 'addRaster', { label: '背景図を追加', icon: 'addTiles', menu: () => connectionItems(app) }, 'newLayer'] },
  { id: 'digitizing', title: 'デジタイジングツールバー', buttons: ['toggleEdit', 'saveEdits', null, 'draw', 'vertices', 'deleteFeatures', null, 'cutFeatures', 'copyFeatures', 'pasteFeatures', null, 'undo', 'redo', null, 'toggleSnap'] },
  { id: 'advanced', title: '高度なデジタイジングツールバー', buttons: ADVANCED },
  { id: 'analysis', title: '地形解析ツールバー', buttons: ['profile', 'hydrology', 'toggleToolbox'] },
  { id: 'geopdf', title: 'GeoPDFエクスポートツールバー', buttons: ['exportGeoPdf'] },
  ...[
    { id: 'paper', title: '用紙ツールバー', buttons: PAPER_SIZES },
    { id: 'mapFrame', title: 'マップフレームツールバー', buttons: ['moveMap', layoutScale(app), 'followMap', 'showAllOnPaper'] },
    { id: 'output', title: '出力ツールバー', buttons: ['printPaper', 'exportPaper'] },
    { id: 'parts', title: 'パーツツールバー', buttons: ADDED_PARTS },
    { id: 'arrange', title: '配置ツールバー', buttons: ['layoutUndo', 'layoutRedo', null, { id: 'raisePart', menu: ['raisePart', 'topPart'] }, { id: 'lowerPart', menu: ['lowerPart', 'bottomPart'] }, null, 'removePart'] },
  ].map((bar) => ({ ...bar, named: true })),
];

const connectionItems = ({ connections, loader }) => connections.list.map((connection) => ({ label: connection.name, icon: 'globe', hint: connection.url, run: () => loader.addTiles(connection) }));
/** 1つだけ選んでいるときの、その種類（'dem'・'vector' など） */
const typeOf = ({ project }) => (project.picked.length === 1 ? project.selected.type : null);

/** 「表示の管理」（レイヤパネルの目のボタン） */
export const VISIBILITY_MENU = ['showAll', 'hideAll', null, 'showPicked', 'hidePicked', 'hideOthers'];

const panelItems = ({ docks }) => docks.list.map(({ id, title, shown }) => ({ label: `${title}パネル`, checked: shown, run: () => (shown ? docks.close(id) : docks.show(id)) }));
/** 作ってあるレイアウト（選ぶと、そのタブを開く） */
const pageItems = ({ book, paper }) => book.list.map(({ id, name }) => ({ label: name, checked: paper.isOpen && id === book.current.id, run: () => paper.show(id) }));
const toolbarItems = ({ toolbars }) => toolbars.list.map(({ id, title, shown }) => ({ label: title, checked: shown, run: () => toolbars.toggle(id) }));

/** ツールバーの空いている所の右クリック：パネルとツールバーの、表示・非表示 */
export const layoutItems = (app) => menuItems(app.commands, [{ heading: 'パネル' }, ...panelItems(app), { heading: 'ツールバー' }, ...toolbarItems(app), null, 'toggleLabels', 'resetPanels']);

/** 「ラスタ」「ベクタ」メニューに出すツール（js/processing/index.js の一覧から、分類の見出し付きで並べる） */
const toolItems = (menu) => {
  const groups = toolGroups(menu), idsOf = (tools, isTop) => tools.filter((tool) => !!tool.isTop === isTop).map(({ id }) => id);
  return [...groups.flatMap(([, tools]) => idsOf(tools, true)), ...groups.flatMap(([heading, tools]) => [null, { heading }, ...idsOf(tools, false)])];
};

const kindMenu = (app) => ({ label: '種類（DEM・DSM・DCM・SLOPE・OTHER）', icon: 'kind', disabled: typeOf(app) !== 'dem', items: () => kindItems(app) });
const opacityMenu = (app) => ({ label: '不透明度', icon: 'opacity', disabled: !app.project.picked.some(isDrawn), items: () => opacityItems(app) });

/**
 * 上部のメニュー [[見出し, 中身]…]。QGIS と同じ考え方で分ける：
 *  「編集」と「ビュー」は、「レイアウト」のタブでは、用紙の編集と表示のものに替わる
 *  ビュー：見る・調べる・測る／レイヤ：加える・直す・見た目・書き出す／ベクタ・ラスタ：データから新しいものを作るツールと、その条件だけ
 *  地図とパネルを使って対話しながら進める解析（水流・集水域）は、メニューには置かず、ツールバーのボタン1つから始める
 */
export function menuBarOf(app) {
  return [
    ['プロジェクト', ['newProject', 'openProject', 'openRecent', null, 'saveProject', 'saveProjectAs', null, 'newLayout', { label: 'レイアウト', icon: 'printer', items: () => [...pageItems(app), null, 'duplicateLayout', 'renameLayout', 'removeLayout'] }, 'showLayout', 'printPaper', 'exportPaper', null, 'exportGeoPdf', null, 'repair']],
    ['編集', () => (app.paper.isOpen ? LAYOUT_EDITS : ['undo', 'redo', null, 'cutFeatures', 'copyFeatures', 'pasteFeatures', 'deleteFeatures', null,
      { label: '選択', icon: 'select', items: ['select', 'searchValues', 'searchPlaces', null, 'selectAll', 'selectInvert', 'clearSelection'] }, null, 'draw', 'vertices', { label: 'ジオメトリを編集', icon: 'moveFeature', items: ADVANCED }, null, 'addField', 'removeField'])],
    ['ビュー', () => [...(app.paper.isOpen ? LAYOUT_VIEWS : ['pan', 'zoomInTool', 'zoomOutTool', null, 'zoomAll', 'zoomSelection', 'zoomLayer', 'zoomNative', 'zoomPrevious', 'zoomNext', 'zoomStepIn', 'zoomStepOut', null, 'toggle3d', 'faceNorth', null,
      'identify', { label: '距離・面積を測る', icon: 'measure', items: ['measureLine', 'measureArea'] }, 'profile']), null,
      { label: 'パネル', items: () => panelItems(app) }, { label: 'ツールバー', items: () => [...toolbarItems(app), null, 'toggleLabels'] }]],
    ['レイヤ', () => [
      { label: 'レイヤを追加', icon: 'addData', items: ['addVector', 'addRaster', 'addCsv', { label: '背景図（XYZ タイル）を追加', icon: 'addTiles', items: () => connectionItems(app) }, null, 'addData', 'addSamples'] }, 'newLayer', null,
      'openTable', 'toggleEdit', 'saveEdits', typeOf(app) === 'dem' ? 'exportRaster' : 'exportLayer', null,
      { label: '見せ方（塗り分け・陰影）', icon: 'style', disabled: typeOf(app) !== 'dem', items: () => modeItems(app) }, 'stretchView', opacityMenu(app), 'layerLabels', 'copyStyle', 'pasteStyle',
      { label: 'スタイルファイル', icon: 'styleSave', items: STYLE_FILES }, null,
      'duplicateLayer', 'renameLayer', 'removeLayer', 'moveTop', 'moveBottom', null, 'addGroup', 'wrapGroup', 'ungroup', { label: '表示の管理', icon: 'eye', items: VISIBILITY_MENU }, null,
      'layerCrs', 'crsFromLayer', null, 'repairLayer', 'layerProperties']],
    ['設定', () => ['setCrs', { label: '座標の表し方', icon: 'crs', items: () => coordinateItems(app) }, null, 'toggleSnap', null, 'toggleLabels', 'resetPanels']],
    ['ベクタ', toolItems('vector')],
    ['ラスタ', () => [...toolItems('raster'), null, { heading: '解析の条件（選択中のラスタ）' }, kindMenu(app)]],
    ['ヘルプ', ['help', 'about']],
  ];
}

/** 「レイアウト」のタブの、「編集」と「ビュー」の中身 */
const LAYOUT_EDITS = ['layoutUndo', 'layoutRedo', null, { heading: 'パーツを追加' }, ...ADDED_PARTS, null, 'moveMap', 'followMap', 'showAllOnPaper', null, { label: '重なりの順', icon: 'raise', items: RAISES }, 'removePart', null, { heading: '用紙' }, ...PAPER_SIZES];
const LAYOUT_VIEWS = ['showMap', null, 'paperZoomIn', 'paperZoomOut', 'paperFit'];

const STYLE_FILES = ['saveStyle', 'loadStyle', 'saveQml'];
const STYLE_ITEMS = ['copyStyle', 'pasteStyle', null, ...STYLE_FILES, null, 'resetStyle', 'showStyle'];
const ORDER_ITEMS = ['removeLayer', 'moveTop', 'moveBottom', 'wrapGroup'];

/** レイヤパネルの右クリック。点・線・面、ラスタ、表、背景図、グループ、ファイルの見つからないレイヤで、中身が違う */
const LAYER_MENUS = {
  vector: (app) => ['zoomLayer', 'zoomSelection', 'featureCount', 'layerLabels', opacityMenu(app), null, 'renameLayer', 'duplicateLayer', ...ORDER_ITEMS, null,
    'openTable', 'toggleEdit', { label: '結合', icon: 'joinTable', items: ['joinTable', 'joinPlace'] }, null,
    { label: 'レイヤの CRS', icon: 'crs', items: ['layerCrs', 'crsFromLayer'] }, { label: 'エクスポート', icon: 'export', items: ['exportLayer'] }, { label: 'スタイル', icon: 'style', items: STYLE_ITEMS }, null, 'layerProperties'],
  dem: (app) => ['zoomLayer', 'zoomNative', 'stretchView', null, kindMenu(app), opacityMenu(app), null, 'renameLayer', 'duplicateLayer', ...ORDER_ITEMS, null,
    { label: 'レイヤの CRS', icon: 'crs', items: ['layerCrs'] }, { label: 'エクスポート', icon: 'export', items: ['exportRaster'] },
    { label: 'スタイル', icon: 'style', items: () => [...modeItems(app), null, ...STYLE_ITEMS] }, null, 'layerProperties'],
  photo: (app) => ['zoomLayer', 'zoomNative', opacityMenu(app), null, 'renameLayer', 'duplicateLayer', ...ORDER_ITEMS, null, { label: 'レイヤの CRS', icon: 'crs', items: ['layerCrs'] }, null, 'layerProperties'],
  table: () => ['openTable', 'joinTable', null, 'renameLayer', ...ORDER_ITEMS],
  tile: (app) => [opacityMenu(app), null, 'renameLayer', 'duplicateLayer', ...ORDER_ITEMS, null, 'layerProperties'],
  flow: (app) => [opacityMenu(app), null, 'renameLayer', 'duplicateLayer', ...ORDER_ITEMS, null, 'resetStyle', 'showStyle', null, 'layerProperties'],
  group: () => ['zoomLayer', null, 'renameLayer', ...ORDER_ITEMS, 'ungroup', null, 'addGroup', null, 'expandAll', 'collapseAll'],
  missing: () => ['repairLayer', 'repair', null, 'renameLayer', ...ORDER_ITEMS],
};
/** いくつも選んでいるときの右クリック：まとめてできることだけ */
const manyMenu = (app) => [{ heading: `${app.project.picked.length} 個を選択中` }, 'zoomLayer', 'showPicked', 'hidePicked', 'hideOthers', opacityMenu(app), null, ...ORDER_ITEMS];
export const layerItems = (app) => menuItems(app.commands, (app.project.picked.length > 1 ? manyMenu : LAYER_MENUS[app.project.selected.type])(app));
