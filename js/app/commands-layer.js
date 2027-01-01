/** コマンドの登録：レイヤ（表示・整理・見た目・座標系・書き出し） */
import { isPlane } from '../core/crs.js';
import { pickFiles } from '../io/open-files.js';
import { lookOf } from '../io/style-file.js';
import { Group, isDrawn } from '../layers/layer-node.js';
import { askName, confirmRemove } from '../ui/dialogs.js';
import { showLayerProperties } from '../ui/layer-properties.js';
import { notify } from '../ui/messages.js';
import { exportRaster } from './export-raster.js';
import { chooseLayerCrs, crsObstacle, setMapCrs } from './layer-crs.js';
import { runExport } from './run-export.js';
import { loadStyle, saveQml, saveStyle } from './style-files.js';

export function registerLayerCommands(app) {
  const { project, view, commands, selection, editor, results, loader, begin } = app;
  /** 1つだけ選んでいて、その種類が types のどれか（省くと、どれでも）か */
  const selected = (...types) => () => project.picked.length === 1 && (!types.length || types.includes(project.selected.type));
  const hasLayers = () => project.layers.length > 0, hasLook = () => selected()() && isDrawn(project.selected);
  /** 選択中のレイヤ（グループは、中のレイヤ）。いくつ選んでいてもよい */
  const pickedLayers = () => project.chosen.flatMap((node) => (node.type === 'group' ? node.layers : [node])), hasPicked = () => project.picked.length > 0;
  const extentOfPicked = () => (hasPicked() ? project.extent(pickedLayers()) : null);

  commands.register('zoomLayer', { label: 'レイヤの領域にズーム', icon: 'zoomLayer', enabled: () => !!extentOfPicked(), run: () => view.zoomTo(extentOfPicked()) });
  commands.register('zoomNative', { label: 'ネイティブ解像度にズーム（100%）', icon: 'zoomNative', hint: 'ラスタの1セルを、画面の1点に合わせます', enabled: selected('dem', 'photo'), run: () => view.zoomToResolution(project.selected.grid.rx, project.selected.extent) });
  commands.register('stretchView', { label: '現在の領域に引き伸ばす', icon: 'stretch', hint: '画面に見えている範囲の最低〜最高に、色を合わせます（2D で、連続の色のとき）', enabled: () => selected('dem')() && !view.is3d && project.selected.style.mode !== 'shade' && !project.selected.style.classed, run: () => {
    const range = project.selected.rangeWithin(view.viewExtent());
    if (range && range[1] > range[0]) project.setStyle(project.selected, { min: range[0], max: range[1] });
    else notify('info', '色を合わせられませんでした', '画面の中に、このレイヤの値がありません。');
  } });

  commands.register('openTable', { label: '属性テーブルを開く', short: '属性テーブル', icon: 'table', key: 'F6', enabled: selected('vector', 'table'), run: () => {
    app.table.show(project.selected);
    app.docks.show('table');
  } });
  commands.register('layerProperties', { label: 'プロパティ…', short: 'レイヤプロパティ', icon: 'properties', enabled: hasLook, run: () => showLayerProperties(project.selected, app) });
  commands.register('showStyle', { label: 'シンボロジを開く', icon: 'style', enabled: hasLook, run: () => {
    app.properties.show('style');
    app.docks.show('properties');
  } });
  commands.register('featureCount', { label: '地物の数を表示', hint: 'レイヤ名の後ろに出します', enabled: selected('vector'), checked: () => !!project.selected?.style?.count, run: () => project.setStyle(project.selected, { count: !project.selected.style.count }) });
  commands.register('layerLabels', { label: 'ラベルを表示', icon: 'label', hint: '選択中のレイヤの属性を、地図に文字で出します', enabled: () => selected('vector')() && project.selected.fields.length > 0, checked: () => !!project.selected?.style?.labels, run: () => {
    const layer = project.selected;
    project.setStyle(layer, { labels: !layer.style.labels, labelField: layer.style.labelField || layer.fields[0].name });
  } });

  commands.register('exportLayer', { label: '名前を付けて地物をエクスポート…', short: 'エクスポート', icon: 'export', hint: 'シェイプファイルか GeoJSON に書き出します', enabled: selected('vector'),
    run: () => runExport(project.selected, { project, loader, begin, span: results.settings.span }) });
  commands.register('exportRaster', { label: '名前を付けてラスタをエクスポート…', short: 'ラスタのエクスポート', icon: 'export', hint: 'GeoTIFF（.tif）に書き出します', enabled: selected('dem'), run: () => exportRaster(project.selected, app) });

  commands.register('duplicateLayer', { label: 'レイヤを複製', icon: 'duplicate', hint: '同じデータを、別の見た目で表示するレイヤを作ります', enabled: hasLook, run: () => {
    const layer = project.selected, { parent } = layer, copy = Object.assign(layer.duplicate(), { name: `${layer.name} のコピー` });
    project.add(copy, { parent, index: parent.children.indexOf(layer) });
  } });
  commands.register('addGroup', { label: 'グループの追加', icon: 'addGroup', enabled: hasLayers, run: async () => {
    const name = await askName('グループの追加', 'グループ'), at = project.selected;
    if (!name) return;
    project.add(new Group(name), at ? { parent: at.parent, index: at.parent.children.indexOf(at) } : {});
  } });
  commands.register('wrapGroup', { label: 'グループにまとめる…', icon: 'wrap', enabled: hasPicked, run: async () => {
    const nodes = project.chosen, name = await askName('グループにまとめる', 'グループ');
    if (name) project.wrap(nodes, name);
  } });
  commands.register('ungroup', { label: 'グループを解除', icon: 'ungroup', hint: '中のレイヤは残ります', enabled: selected('group'), run: () => project.unwrap(project.selected) });
  commands.register('renameLayer', { label: 'レイヤの名前を変更…', icon: 'rename', enabled: selected(), run: async () => {
    const node = project.selected, name = await askName(node.type === 'group' ? 'グループ名の変更' : 'レイヤ名の変更', node.name);
    if (name) project.rename(node, name);
  } });
  commands.register('repairLayer', { label: 'ファイルを選び直す…', icon: 'repair', hint: '⚠ のレイヤに使うファイルを選びます', enabled: selected('missing'), run: async () => loader.repairWith(project.selected, await pickFiles()) });
  commands.register('removeLayer', { label: 'レイヤを削除…', icon: 'trash', hint: '元のファイルは消えません', enabled: hasPicked, run: async () => {
    const nodes = project.chosen, inside = pickedLayers(), left = project.layers.filter((l) => !inside.includes(l));
    const unsaved = inside.some((l) => editor.isEditing(l) && editor.dirty && !left.some((other) => other.data === l.data));
    if (await confirmRemove(nodes, unsaved)) project.remove(nodes);
  } });
  const toEdge = (top) => () => project.move(project.chosen, project.root, top ? 0 : project.root.children.length);
  /** 選択中のものが、もう一番上（下）に並んでいるか */
  const isAtEdge = (top) => { const { chosen, root: { children } } = project; return (top ? children.slice(0, chosen.length) : children.slice(-chosen.length)).every((node, i) => node === chosen[i]); };
  commands.register('moveTop', { label: '一番上に移動', icon: 'moveTop', enabled: () => hasPicked() && !isAtEdge(true), run: toEdge(true) });
  commands.register('moveBottom', { label: '一番下に移動', icon: 'moveBottom', enabled: () => hasPicked() && !isAtEdge(false), run: toEdge(false) });

  commands.register('layerCrs', { label: 'レイヤの座標系を設定…', icon: 'crs', hint: '座標の値は変えずに、読み方だけを選び直します', enabled: () => selected('vector', 'dem', 'photo')() && !crsObstacle(project.selected, app), run: () => chooseLayerCrs(project.selected, app) });
  commands.register('crsFromLayer', { label: '地図の座標系をこのレイヤに合わせる', icon: 'globe', enabled: () => selected('vector')() && commands.isEnabled('setCrs') && project.selected.epsg !== project.epsg && isPlane(project.selected.epsg), run: () => setMapCrs(app, project.selected.epsg) });

  // ---- 見た目のコピーと、スタイルファイル ----
  let held = null;                     // { layer の種類, style, opacity }
  const family = (layer) => layer?.kind ?? layer?.geometry ?? layer?.type;
  commands.register('copyStyle', { label: 'スタイルをコピー', icon: 'styleCopy', enabled: selected('dem', 'vector'), run: () => { held = { family: family(project.selected), style: lookOf(project.selected), opacity: project.selected.opacity }; commands.refresh(); } });
  commands.register('pasteStyle', { label: 'スタイルを貼り付け', icon: 'paste', hint: '同じ種類のレイヤに貼り付けられます', enabled: () => !!held && selected()() && held.family === family(project.selected), run: () => {
    const { selected: layer } = project;
    project.setStyle(layer, layer.type === 'vector' ? { ...held.style, heightField: layer.style.heightField } : held.style);          // 点を置く高さは、見た目ではないので、写さない
    project.setDisplay(layer, { opacity: held.opacity });
  } });
  commands.register('resetStyle', { label: '初めの見た目に戻す', icon: 'refresh', enabled: selected('dem', 'vector', 'flow'), run: () => { project.selected.resetStyle(); project.setStyle(project.selected, {}); } });

  const styleCommand = (id, label, icon, run) => commands.register(id, { label, icon, enabled: selected('dem', 'vector'), run: () => run(project.selected, notify, project) });
  styleCommand('saveStyle', 'スタイルを保存（.yml）', 'styleSave', saveStyle);
  styleCommand('loadStyle', 'スタイルを読み込む（.yml/.qml）', 'styleOpen', loadStyle);
  styleCommand('saveQml', 'QGIS形式で書き出す（.qml）', 'export', saveQml);

  // ---- 表示の管理 ----
  const showOnly = (test) => () => project.layers.forEach((layer) => { if (layer.visible !== test(layer)) project.setDisplay(layer, { visible: test(layer) }); });
  commands.register('showAll', { label: 'すべてのレイヤを表示', icon: 'eye', enabled: hasLayers, run: showOnly(() => true) });
  commands.register('hideAll', { label: 'すべてのレイヤを隠す', icon: 'eyeOff', enabled: hasLayers, run: showOnly(() => false) });
  commands.register('showPicked', { label: '選択中のレイヤを表示', icon: 'eye', enabled: hasPicked, run: () => project.setDisplay(project.picked, { visible: true }) });
  commands.register('hidePicked', { label: '選択中のレイヤを隠す', icon: 'eyeOff', enabled: hasPicked, run: () => project.setDisplay(project.picked, { visible: false }) });
  commands.register('hideOthers', { label: '選択中のレイヤだけを表示', icon: 'eye', enabled: () => pickedLayers().length > 0, run: () => { const chosen = pickedLayers(); showOnly((layer) => chosen.includes(layer))(); } });
  const expand = (expanded) => () => { const each = (node) => { node.expanded = expanded; node.children?.forEach(each); }; project.root.children.forEach(each); project.emit('layers'); };
  commands.register('expandAll', { label: 'すべて展開', icon: 'expandAll', enabled: hasLayers, run: expand(true) });
  commands.register('collapseAll', { label: 'すべて折りたたむ', icon: 'collapseAll', enabled: hasLayers, run: expand(false) });
}
