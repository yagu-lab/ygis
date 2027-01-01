/** コマンドの登録：編集・選択・計測 */
import { hasRows } from '../layers/layer-node.js';
import { notify } from '../ui/messages.js';
import { searchPlaces } from '../ui/place-search.js';
import { searchable } from '../ui/search-window.js';
import { searchValues } from '../ui/value-search.js';
import { FeatureClipboard } from './feature-clipboard.js';

export function registerEditCommands(app) {
  const { project, view, commands, selection, editor } = app;
  const { tools, select, identify, measure, profile, draw, vertices, move, rotate, ring, fill, unring, split } = app.mapTools, { digitizing } = app, clipboard = new FeatureClipboard(project, editor, selection);
  const hasMap = () => !!project.epsg, using = (tool) => () => tools.isUsing(tool);
  const editing = () => !!editor.layer, chosen = () => [...selection.features], isVector = () => project.selected?.type === 'vector';

  const startEditing = (layer) => {
    editor.start(layer);
    if (!layer.shown) notify('info', `「${layer.name}」は非表示です`, 'レイヤパネルのチェックを付けると表示されます。');
  };

  // ---- 編集 ----
  commands.register('newLayer', { label: '新規シェイプファイルレイヤ…', short: '新規レイヤ', icon: 'newLayer', hint: '点・線・面のシェイプファイルを、新しく作ります', run: async () => {
    const made = await editor.create();
    if (!made?.editing || !await editor.finish()) return;
    editor.start(made.layer);
    tools.use(draw);
  } });
  commands.register('toggleEdit', { label: '編集モード切替', icon: 'edit', hint: '選択中のレイヤの編集を、始める・終えます',
    enabled: () => editing() || isVector(), checked: () => editor.isEditing(project.selected), run: async () => {
      const layer = project.selected, stop = editor.isEditing(layer) || layer?.type !== 'vector';
      if (await editor.finish() && !stop) startEditing(layer);
    } });
  commands.register('saveEdits', { label: 'レイヤ保存', icon: 'saveEdits', hint: '編集内容を、シェイプファイルに保存します', enabled: () => editor.dirty, run: () => editor.save() });
  commands.register('draw', { label: '地物を追加', icon: 'addFeature', hint: '編集中のレイヤに、地物を追加します', enabled: editing, checked: using(draw), run: () => tools.toggle(draw) });
  commands.register('vertices', { label: '頂点ツール', icon: 'vertices', hint: '頂点を移動・追加・削除します', enabled: editing, checked: using(vertices), run: () => tools.toggle(vertices) });
  const toolState = (tool, ...geometries) => ({ enabled: () => editing() && (!geometries.length || geometries.includes(editor.layer.geometry)), checked: using(tool), run: () => tools.toggle(tool) });
  commands.register('moveFeatures', { label: '地物を移動', icon: 'moveFeature', hint: 'クリックで持ち上げ、もう一度クリックで置きます（ドラッグも可）', ...toolState(move) });
  commands.register('rotateFeatures', { label: '地物を回転', icon: 'rotateFeature', hint: 'クリックで持ち上げて回し、もう一度クリックで決めます（Shift で 15° ずつ）', ...toolState(rotate) });
  commands.register('addRing', { label: 'リングを追加', icon: 'addRing', hint: 'ポリゴンの内側をくり抜きます', ...toolState(ring, 'polygon') });
  commands.register('fillRing', { label: 'リングを充填', icon: 'fillRing', hint: 'ポリゴンの内側をくり抜き、そこを新しいポリゴンで埋めます', ...toolState(fill, 'polygon') });
  commands.register('deleteRing', { label: 'リングを削除', icon: 'deleteRing', hint: 'ポリゴンの穴をクリックして、ふさぎます', ...toolState(unring, 'polygon') });
  commands.register('splitFeatures', { label: '地物を分割', icon: 'splitFeature', hint: '横切る線を描いて、ライン・ポリゴンを切り分けます', ...toolState(split, 'line', 'polygon') });
  commands.register('mergeFeatures', { label: '選択地物を結合', icon: 'mergeFeatures', hint: '選択中の2つ以上の地物を、1つにまとめます', enabled: () => digitizing.chosen.length > 1, run: () => digitizing.merge() });
  commands.register('deleteFeatures', { label: '選択地物を削除', icon: 'trash', key: 'Delete', also: ['Backspace'], enabled: () => editor.isEditing(selection.layer), run: () => editor.removeFeatures(chosen()) });
  commands.register('cutFeatures', { label: '地物の切り取り', icon: 'cut', key: 'Ctrl+X', gentle: true, enabled: () => editor.isEditing(selection.layer) && noText(), run: () => { clipboard.copy(selection.layer, chosen()); editor.removeFeatures(chosen()); } });
  commands.register('copyFeatures', { label: '地物のコピー', icon: 'copy', key: 'Ctrl+C', gentle: true, hint: 'ほかのレイヤや、表計算ソフト（属性のみ）に貼り付けられます', enabled: () => !!selection.layer && noText(), run: () => { clipboard.copy(selection.layer, chosen()); commands.refresh(); } });
  commands.register('pasteFeatures', { label: '地物の貼り付け', icon: 'paste', key: 'Ctrl+V', gentle: true, hint: '編集中のレイヤの、同じ場所に貼り付けます', enabled: () => editing() && !clipboard.isEmpty, run: () => clipboard.paste() });
  commands.register('undo', { label: '元に戻す', icon: 'undo', key: 'Ctrl+Z', enabled: () => !!editor.layer?.data.canUndo, run: () => editor.undo() });
  commands.register('redo', { label: 'やり直す', icon: 'redo', key: 'Ctrl+Shift+Z', also: ['Ctrl+Y'], enabled: () => !!editor.layer?.data.canRedo, run: () => editor.redo() });
  commands.register('toggleSnap', { label: 'スナップ', icon: 'snap', hint: '近くの頂点や線に、ぴったり合わせます', checked: () => editor.snapping, run: () => editor.toggleSnapping() });
  commands.register('addField', { label: 'フィールド追加…', icon: 'addField', enabled: editing, run: () => editor.addField() });
  commands.register('removeField', { label: 'フィールド削除…', icon: 'removeField', enabled: () => !!editor.layer?.fields.length, run: () => editor.removeFields() });

  // ---- 選択 ----
  const target = () => (hasRows(project.selected) ? project.selected : selection.layer);
  commands.register('select', { label: '地物を選択', icon: 'select', hint: 'クリックで1つ、ドラッグで範囲を選びます（Shift で追加）', enabled: hasMap, checked: using(select), run: () => tools.toggle(select) });
  commands.register('selectAll', { label: 'すべての地物を選択', icon: 'selectAll', key: 'Ctrl+A', enabled: () => !!target()?.features.length, run: () => selection.set(target(), target().features) });
  commands.register('selectInvert', { label: '選択を反転', icon: 'selectInvert', enabled: () => !!target()?.features.length, run: () => {
    const layer = target(), now = selection.layer?.data === layer.data ? selection.features : new Set();
    selection.set(layer, layer.features.filter((f) => !now.has(f)));
  } });
  commands.register('clearSelection', { label: 'すべて選択解除', icon: 'clearSelection', key: 'Ctrl+Shift+A', enabled: () => !!selection.layer, run: () => selection.clear() });
  const canSearch = () => searchable(project).some(({ features }) => features.length);
  commands.register('searchValues', { label: '属性検索…', short: '属性検索', icon: 'searchValues', hint: 'フィールドの値や面積・長さの条件に合う地物を選びます', enabled: canSearch, run: () => searchValues(app) });
  commands.register('searchPlaces', { label: '空間検索…', short: '空間検索', icon: 'searchPlaces', hint: 'ほかのレイヤと重なる・近くにあるなど、位置の関係で地物を選びます', enabled: canSearch, run: () => searchPlaces(app) });
  commands.register('zoomSelection', { label: '選択地物へズーム', icon: 'zoomSelection', enabled: () => chosen().some((f) => f.box), run: () => view.zoomTo(selection.extent) });

  // ---- 調べる・測る ----
  const measuring = (geometry) => ({ enabled: hasMap, checked: () => tools.isUsing(measure) && measure.geometry === geometry, run: () => {
    if (measure.geometry !== geometry) measure.setGeometry(geometry); else if (tools.isUsing(measure)) { tools.use(null); return; }
    tools.use(measure);
  } });
  commands.register('identify', { label: '地物情報表示', short: '地物情報', icon: 'identify', key: 'I', hint: 'クリックした地物の、距離・面積・勾配と属性を見ます', enabled: hasMap, checked: using(identify), run: () => tools.toggle(identify) });
  commands.register('measure', { label: '距離・面積を測る', short: '計測', icon: 'measure', key: 'M', hint: '線や面を描いて、水平と斜面（DEM の地形）の距離・面積を測ります', enabled: hasMap, checked: using(measure), run: () => tools.toggle(measure) });
  commands.register('measureLine', { label: '線を測る（水平距離・斜距離・勾配）', ...measuring('line') });
  commands.register('measureArea', { label: '面を測る（水平面積・斜面積・周囲長）', ...measuring('polygon') });
  commands.register('profile', { label: '縦断面図（1:1）', short: '断面(1:1)', icon: 'profile', hint: '選択中の線か、地図に描いた線の断面を、実際の角度のまま表示します', enabled: () => project.hasDem, checked: using(profile), run: () => {
    if (tools.isUsing(profile)) { tools.use(null); return; }
    app.docks.show('profile');
    if (!app.profile.showSelection()) tools.use(profile);
  } });
}

/** 画面の文字を選んでいないか（選んでいるときの Ctrl+C は、その文字のコピー） */
const noText = () => !String(getSelection());
