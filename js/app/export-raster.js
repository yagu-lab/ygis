/** 名前を付けてラスタをエクスポート：全体か、画面の範囲の値を、もとの細かさのまま GeoTIFF に書き出す */
import { clipGrid } from '../analysis/resample.js';
import { Problem } from '../core/problem.js';
import { chooseTarget, savedName, saving, writeTarget } from '../io/save-file.js';
import { gridOf, madeText, makeRaster, outputOf, sizeProblem } from '../processing/raster-job.js';
import { askRasterExport } from '../ui/dialogs.js';
import { notify } from '../ui/messages.js';

export async function exportRaster(layer, { view, loader, begin }) {
  const whole = gridOf(layer), part = view.is3d ? null : clipGrid(whole, view.viewExtent()), options = await askRasterExport(layer, !!part);
  if (!options) return;
  const isPart = options.area === 'view', target = await chooseTarget(`${layer.name}${isPart ? '_part' : layer.grid.step > 1 ? '_full' : ''}`,           // 元ファイルから読みながら書くときは、同じ名前を勧めない
     'GeoTIFF', '.tif');
  if (!target) return;
  await begin('エクスポートできませんでした', saving(target, async (progress) => {
    const out = { ...(isPart ? part : whole), epsg: layer.epsg, ...outputOf(layer) }, tooLarge = sizeProblem(out, '必要な所を画面に出して、「画面に見えている範囲」を選んでください。');
    if (tooLarge) throw new Problem(tooLarge);
    const { file } = await makeRaster('warp', [layer], layer.epsg, { out, isSmooth: false }, progress);
    await writeTarget(target, file);
    if (options.addLayer) await loader.open([{ file: target.handle ? await target.handle.getFile() : new File([file], target.name), handle: target.handle }], { quiet: true, kind: layer.kind });
    notify('success', 'エクスポートしました', `${savedName(target)}　${madeText(file, out)}`);
  }));
}
