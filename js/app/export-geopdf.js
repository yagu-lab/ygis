/** 地図をPDFにエクスポート（GeoPDF）：囲んだ範囲を、いまの見た目と縮尺のまま、位置情報の付いた PDF にする */
import { bytes, num } from '../core/format.js';
import { geoPdf } from '../io/geopdf.js';
import { baseName } from '../io/open-files.js';
import { chooseTarget, savedName, saving, writeTarget } from '../io/save-file.js';
import { DPI, drawSheet, sheetOf } from '../map/paper.js';
import { notify } from '../ui/messages.js';

/** 背景図を取り寄せられず、粗いか、白いままの所があることを知らせる */
export const warnOfTiles = () => notify('warning', '背景図の一部を取り寄せられませんでした', '粗い画像か、白いままの所があります。');

/** extent：範囲 [西, 南, 東, 北] → 保存できたか */
export async function exportGeoPdf(extent, { project, view, labels, session, begin }) {
  const sheet = sheetOf(extent, view.scale), target = await chooseTarget(session.name, 'GeoPDF', '.pdf');
  if (!target) return false;
  let saved = false;
  await begin('GeoPDF を保存できませんでした', saving(target, async (progress) => {
    const { pieces, missing } = await drawSheet({ view, labels, project }, sheet, progress);
    progress.onProgress('ファイルを書き込んでいます', 1);
    const blob = geoPdf({ ...sheet, pieces, dpi: DPI, epsg: project.epsg, title: baseName(target.name) });
    await writeTarget(target, blob);
    saved = true;
    notify('success', 'GeoPDF を保存しました', `${savedName(target)}　1:${num(sheet.scale)}・${DPI} DPI・${bytes(blob.size)}`);
    if (missing) warnOfTiles();
  }), true);
  return saved;
}
