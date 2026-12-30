/** コマンドの登録：印刷レイアウト（増やす・複製・名前・削除、用紙・マップフレーム・パーツ・重なりの順、印刷とエクスポート） */
import { MOST } from '../sheet/book.js';
import { PARTS } from '../sheet/sheet.js';
import { exportPaper, printPaper } from './export-layout.js';

/** 用紙の選択肢：コマンドの名前 → [用紙, 横向きか, 大きさ] */
const PAPERS = { paperA4Tall: ['A4', false, '210×297'], paperA4Wide: ['A4', true, '297×210'], paperA3Tall: ['A3', false, '297×420'], paperA3Wide: ['A3', true, '420×297'] };
/** 加えられるパーツ：コマンドの名前 → [種類, 説明（名前だけでは分かりにくいもの）] */
const ADDED = {
  addMapFrame: ['map', '地図を映す枠。いくつでも置けます'],
  addNorth: ['north'],
  addScaleBar: ['scalebar'],
  addLegend: ['legend'],
  addText: ['text'],
  addPolygon: ['polygon', '背景の箱・囲み枠・区切り線'],
  addCredit: ['credit', '出典・座標系・作成日'],
};
/** 重なりの順：コマンドの名前 → [名前, 短い名前, アイコン, いくつ手前へ動かすか] */
const RAISED = {
  raisePart: ['1つ前面へ', '前面へ', 'raise', 1],
  lowerPart: ['1つ背面へ', '背面へ', 'lower', -1],
  topPart: ['最前面へ', '最前面へ', 'moveTop', Infinity],
  bottomPart: ['最背面へ', '最背面へ', 'moveBottom', -Infinity],
};

export function registerLayoutCommands(app) {
  const { commands, sheet, book } = app;
  const layout = (id, spec) => commands.register(id, { place: 'layout', ...spec }), hasMap = () => !!sheet.map?.center, hasParts = () => sheet.parts.length > 0;

  commands.register('showLayout', { place: 'map', label: '印刷レイアウトを開く', short: '印刷', icon: 'printer', key: 'Ctrl+P', hint: 'A4・A3 の用紙に地図を置いて、印刷・PDF・画像にします', run: () => app.paper.show() });
  commands.register('newLayout', { label: '新規印刷レイアウト', icon: 'addLayout', hint: `1つのプロジェクトに ${MOST} つまで作れます`, enabled: () => !book.isFull, run: () => { book.add(); app.paper.show(); } });
  layout('duplicateLayout', { label: 'レイアウトを複製', icon: 'duplicate', hint: `用紙・パーツ・設定ごと複製します（${MOST} つまで）`, enabled: () => !book.isFull, run: () => book.duplicate(book.current.id) });
  layout('renameLayout', { label: 'レイアウトの名前を変更', icon: 'rename', run: () => app.places.rename(book.current.id) });
  layout('removeLayout', { label: 'レイアウトを削除', icon: 'trash', hint: '最後の1つは消せません', enabled: () => book.list.length > 1, run: () => app.places.remove(book.current.id) });
  layout('showMap', { label: 'マップに戻る', icon: 'mapTab', run: () => app.paper.hide() });

  for (const [id, [paper, landscape, size]] of Object.entries(PAPERS)) {
    const name = `${paper} ${landscape ? '横' : '縦'}`;
    layout(id, { label: `${name}（${size} mm）`, short: name, icon: landscape ? 'paperWide' : 'paperTall', hint: '置いてあるパーツも、用紙に合わせて動きます', checked: () => sheet.paper === paper && sheet.landscape === landscape, run: () => sheet.setPaper(paper, landscape) });
  }

  layout('moveMap', { label: '地図を動かす', icon: 'panMap', hint: 'ドラッグで移動、ホイールで縮尺を変えます（マップフレームのダブルクリックでも切り替わります）', enabled: hasMap, checked: () => app.paper.isActive, run: () => app.paper.activate(!app.paper.isActive) });
  layout('followMap', { label: 'マップの表示に合わせる', short: 'マップに合わせる', icon: 'followMap', hint: '「マップ」タブで見えている所を映します', enabled: hasMap, run: () => app.paper.followMap() });
  layout('showAllOnPaper', { label: '全体を入れる', short: '全体', icon: 'zoomAll', hint: '表示中のレイヤが、すべて収まる縮尺にします', enabled: hasMap, run: () => app.paper.showAll() });

  for (const [id, [type, hint]] of Object.entries(ADDED)) {
    const { label, icon } = PARTS[type];
    layout(id, { label: `${label}を追加`, short: label, icon, hint, run: () => { const part = sheet.add(type); if (type === 'text') app.paper.editText(part); } });
  }
  for (const [id, [label, short, icon, step]] of Object.entries(RAISED)) layout(id, { label, short, icon, enabled: () => sheet.canRaise(sheet.selected, step), run: () => sheet.raise(sheet.selected, step) });
  layout('removePart', { label: 'パーツを削除', short: '削除', icon: 'trash', key: 'Delete', also: ['Backspace'], enabled: () => !!sheet.selected, run: () => sheet.remove(sheet.selected) });
  layout('layoutUndo', { label: '元に戻す', icon: 'undo', key: 'Ctrl+Z', enabled: () => sheet.canUndo, run: () => sheet.undo() });
  layout('layoutRedo', { label: 'やり直す', icon: 'redo', key: 'Ctrl+Shift+Z', also: ['Ctrl+Y'], enabled: () => sheet.canRedo, run: () => sheet.redo() });

  layout('paperZoomIn', { label: '用紙を大きく表示', icon: 'zoomIn', key: '+', also: [';'], run: () => app.paper.zoomBy(1.25) });
  layout('paperZoomOut', { label: '用紙を小さく表示', icon: 'zoomOut', key: '-', run: () => app.paper.zoomBy(1 / 1.25) });
  layout('paperFit', { label: '用紙の全体を表示', icon: 'zoomAll', key: '0', run: () => app.paper.fit() });

  layout('printPaper', { label: '印刷…', short: '印刷', icon: 'printer', key: 'Ctrl+P', hint: '実際の大きさで印刷します', enabled: hasParts, run: () => printPaper(app) });
  layout('exportPaper', { label: 'エクスポート（PDF・JPEG・PNG）…', short: 'エクスポート', icon: 'export', enabled: hasParts, run: () => exportPaper(app) });
}
