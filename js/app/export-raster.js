/** 名前を付けてラスタをエクスポート：全体か、画面の範囲の高さの表を、GeoTIFF に書き出す */
import { clamp, num, short } from '../core/format.js';
import { writeGeoTiff } from '../io/geotiff-writer.js';
import { chooseTarget, savedName, saving, writeTarget } from '../io/save-file.js';
import { askRasterExport } from '../ui/dialogs.js';
import { notify } from '../ui/messages.js';

/** 範囲 [西, 南, 東, 北] に掛かるセルだけを切り出す（掛からなければ null） */
function crop({ data, w, h, rx, ry, x0, y0, epsg }, [west, south, east, north]) {
  const left = clamp(Math.floor((west - x0) / rx), 0, w), right = clamp(Math.ceil((east - x0) / rx), 0, w), top = clamp(Math.floor((y0 - north) / ry), 0, h), bottom = clamp(Math.ceil((y0 - south) / ry), 0, h);
  if (right <= left || bottom <= top) return null;
  const width = right - left, part = new Float32Array(width * (bottom - top));
  for (let row = top; row < bottom; row++) part.set(data.subarray(row * w + left, row * w + right), (row - top) * width);
  return { data: part, w: width, h: bottom - top, rx, ry, x0: x0 + left * rx, y0: y0 - top * ry, epsg };
}

export async function exportRaster(layer, { view, loader, begin }) {
  const { extent } = layer, part = view.is3d ? null : crop(layer, view.viewExtent());
  const options = await askRasterExport(layer, !!part);
  if (!options) return;
  const target = await chooseTarget(`${layer.name}${options.area === 'view' ? '_切り出し' : ''}`, 'GeoTIFF', '.tif');
  if (!target) return;
  await begin('エクスポートできませんでした', saving(target, async (progress) => {
    const grid = options.area === 'view' ? part : crop(layer, extent), blob = await writeGeoTiff(grid, progress);
    await writeTarget(target, blob);
    notify('success', 'エクスポートしました', `${savedName(target)}　${num(grid.w)} × ${num(grid.h)} セル・${short(grid.rx)} m メッシュ`);
    if (options.addLayer) await loader.open([{ file: target.handle ? await target.handle.getFile() : new File([blob], target.name), handle: target.handle }]);
  }));
}
