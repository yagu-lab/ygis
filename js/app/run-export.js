/** 名前を付けてエクスポート：設定と保存先を選んでもらい、書き出す。シェイプファイルは、選んだフォルダに .shp 一式（5つのファイル）をそのまま書く */
import { num } from '../core/format.js';
import { explain } from '../core/problem.js';
import { fitsEncoding } from '../io/dbf.js';
import { download, exportLayer } from '../io/export-layer.js';
import { folders } from '../io/folders.js';
import { baseName } from '../io/open-files.js';
import { chooseTarget, savedName, saving, writeFolder, writeTarget } from '../io/save-file.js';
import { askExport } from '../ui/dialogs.js';
import { notify } from '../ui/messages.js';
import { lossNote, mainFiles, mayWrite } from './save-layer.js';

/** 選んだ保存先（GeoJSON）に書く → 開き直すための entry の一覧 */
async function writeOne(target, text) {
  const blob = new Blob([text], { type: 'application/geo+json' });
  await writeTarget(target, blob);
  return [{ file: target.handle ? await target.handle.getFile() : new File([blob], target.name), handle: target.handle }];
}

/** span：最大勾配を見る区間 m、begin：進み具合と中止ボタンを出しながら作業する（main.js） */
export async function runExport(layer, { project, loader, begin, span }) {
  const check = async (folder, name) => {
    try {
      return await mayWrite(folder, mainFiles(name), project.layers) ? '' : null;
    } catch (error) {
      return explain(error);
    }
  };
  const surface = project.terrain, options = await askExport(layer, project.epsg, { surface, span, check });
  if (!options) return;
  const { format, encoding, folder, addLayer } = options, isShapefile = format === 'shp', target = isShapefile ? null : await chooseTarget(options.name, 'GeoJSON', '.geojson');
  if (!isShapefile && !target) return;
  const name = target ? baseName(target.name) : options.name;
  await begin('エクスポートできませんでした', saving(target, async (progress) => {
    const { files, partial, cut } = await exportLayer(layer, name, surface, { ...options, span }, progress);
    if (folder) folders.visit(folder);
    const entries = target ? await writeOne(target, files.geojson) : folder ? await writeFolder(folder, name, files) : await download(name, files);
    if (addLayer) await loader.open(entries, { quiet: true });
    const [{ file, handle }] = entries, cautions = [
      lossNote(cut, encoding),
      isShapefile && !fitsEncoding(layer.fields, layer.features.map(({ values }) => values), encoding) && 'Shift_JIS では書けない文字が、「?」に置きかわりました。文字コードを UTF-8 にすると、そのまま書き出せます。',
      partial && `${num(partial)} 件の地物で、DEM（${surface.name}）の範囲外を、水平として計算しました（すべて範囲外なら空欄）。`,
    ].filter(Boolean);
    notify(cautions.length ? 'warning' : 'success', 'エクスポートしました', [folder ? `${file.name}（フォルダ「${folder.name}」）` : savedName({ name: file.name, handle }), ...cautions]);
  }));
}
