/** シェイプファイルを新しく作る・レイヤの編集内容を保存する。元のファイルを壊さないことを最優先にし、少しでも内容が失われる上書きはしない */
import { isPlane } from '../core/crs.js';
import { explain, Problem } from '../core/problem.js';
import { encodingFor, fitsEncoding, readDbf, TEXT_BYTES } from '../io/dbf.js';
import { download, shapefileSet } from '../io/export-layer.js';
import { folders } from '../io/folders.js';
import { baseName, extension } from '../io/open-files.js';
import { chooseFolder, safeName, savedName, STALE, writeFolder, writeTogether } from '../io/save-file.js';
import { readShp } from '../io/shapefile.js';
import { unzip, zip } from '../io/zip.js';
import { FeatureSet } from '../layers/feature-set.js';
import { VectorLayer } from '../layers/vector-layer.js';
import { askOverwrite, askSaveLayer } from '../ui/edit-dialogs.js';
import { notify } from '../ui/messages.js';

const agreed = new WeakSet();            // 上書きしてよいと、一度答えてもらったデータ
const ours = new Set();                  // YGIS が書き込んだファイルの印（同じ .zip の別のレイヤを保存するとき、ほかのソフトの書き換えと間違えないため）
const stamp = ({ name, size, lastModified }) => `${name}/${size}/${lastModified}`;
const rowsOf = (features) => features.map((f) => f.values);
const sourceOf = (entries, rest = {}) => ({ files: entries.map(({ file, handle }) => ({ name: file.name, size: file.size, lastModified: file.lastModified, handle })), ...rest });

/** 元のファイルに上書きできない理由（できるなら空） */
function obstacleOf({ source, extra, encoding, damage, fields, features }) {
  const main = source.entry ?? source.files[0].name, has = (ext) => source.files.some((f) => f.handle && extension(f.name) === ext);
  if (extension(main) !== 'shp') return '元のファイルが、シェイプファイルではないためです。';
  if (damage) return 'ファイルが壊れていて、上書きすると、読み取れなかった分が消えるためです。';
  if (extra) return extra === 'Z' ? '上書きすると、点ごとの高さ（Z 値）が消えるためです。' : '上書きすると、点ごとの計測値（M 値）が消えるためです。';
  if (fields.some((f) => !'CNFDLI'.includes(f.type))) return '上書きすると、特別な型のフィールド（長い文章など）が消えるためです。';
  if (encoding === 'euc-jp') return '属性の文字コード（EUC-JP）で書き戻せないためです。';
  if (!fitsEncoding(fields, rowsOf(features), encoding)) return 'Shift_JIS では書けない文字（絵文字など）が、属性に入っているためです（新しいファイルは UTF-8 になります）。';
  if (source.entry ? !source.files[0].handle : !['shp', 'shx', 'dbf'].every(has)) return '.shp・.shx・.dbf がそろっていないか、ブラウザが上書きに対応していないためです。';
  return '';
}

/** 保存する中身を作り、読み直して確かめる */
function build(data) {
  const { geometry, fields, epsg, features } = data, rows = rowsOf(features), encoding = encodingFor(data, rows);
  const { files, cut } = shapefileSet({ geometry, fields, shapes: features.map((f) => f.source), rows, epsg: isPlane(epsg) ? epsg : 4326, encoding });
  const count = features.length;
  if (readShp(files.shp.buffer).shapes.length !== count || readDbf(files.dbf.buffer).records.length !== count) throw new Problem('書き出す内容の件数が合わないため、中止しました。ファイルは変えていません。');
  return { files, cut, encoding };
}

/** 値の一部が失われたことの説明（失われていなければ空）。cut：終わりを切った文字のあるフィールドの名前（io/dbf.js の writeDbf） */
export const lossNote = (cut, encoding) => (cut.length ? `長い文字の終わりを切りました。シェイプファイルに入る文字は、漢字で約 ${Math.floor(TEXT_BYTES / (encoding === 'utf-8' ? 3 : 2))} 文字までです：${cut.join('、')}` : '');

/** 元のファイルに上書きする → { source（新しい参照）, loss（失われたものの説明） }（やめたら null） */
async function overwrite(data) {
  const { source } = data, handles = source.files.filter((f) => f.handle);
  // 登録済みのフォルダの中のファイルなら、ファイルごとではなく、入っているフォルダへの書き込みを1度だけ尋ねる
  const place = await folders.locate(handles[0].handle), folder = place && await folders.parentIn(place).catch(() => null);
  await folder?.requestPermission({ mode: 'readwrite' }).catch(() => null);
  for (const { handle } of handles) {
    if (await handle.requestPermission({ mode: 'readwrite' }) !== 'granted') {
      notify('warning', 'レイヤを保存できませんでした', `${handle.name} への書き込みが許可されていません。`);
      return null;
    }
  }
  const current = await Promise.all(handles.map(({ handle }) => handle.getFile()));
  if (current.some((file, i) => file.lastModified !== handles[i].lastModified && !ours.has(stamp(file)))
    && !await askOverwrite('YGIS で開いたあとに、ほかのソフトで変更されています。上書きすると、その変更は消えます。')) return null;

  const { files, cut, encoding } = build(data), written = ['shp', 'shx', 'dbf'];         // 座標系（.prj）と文字コード（.cpg）は変わらないので、触らない
  if (source.entry) {
    const [archive] = handles, base = baseName(source.entry);
    const kept = await Promise.all((await unzip(current[0])).map(async (file) => ({ name: file.path, file })));
    const folder = kept.find(({ file }) => file.name === source.entry).name.slice(0, -source.entry.length);
    const isOurs = ({ file }) => baseName(file.name).toLowerCase() === base.toLowerCase() && [...written, ...STALE].includes(extension(file.name));
    const others = await Promise.all(kept.filter((item) => !isOurs(item)).map(async ({ name, file }) => ({ name, bytes: new Uint8Array(await file.arrayBuffer()) })));
    await writeTogether([{ handle: archive.handle, data: await zip([...others, ...written.map((ext) => ({ name: `${folder}${base}.${ext}`, bytes: files[ext] }))]) }]);
  } else {
    await writeTogether(written.map((ext) => ({ handle: handles.find((f) => extension(f.name) === ext).handle, data: files[ext] })));
    for (const { handle, name } of handles) if (STALE.includes(extension(name))) await handle.remove?.().catch(() => null);
  }
  const left = source.files.filter((f) => !STALE.includes(extension(f.name)));
  return { loss: lossNote(cut, encoding), source: { ...source, files: await Promise.all(left.map(async (f) => {
    const file = f.handle && await f.handle.getFile();
    return file ? { ...f, size: file.size, lastModified: file.lastModified } : f;
  })) } };
}

/**
 * フォルダ folder に、names の名前のファイル（シェイプファイルなら .shp と .dbf）を書いてよいか。同じ名前のファイルがあれば、上書きしてよいか尋ねる（やめたら false）。
 * layers：いま開いているレイヤ。そのファイルを、別の内容で上書きしてしまわないように調べ、当たれば理由を投げる
 */
export async function mayWrite(folder, names, layers) {
  const found = (await Promise.all(names.map((name) => folder.getFileHandle(name).catch(() => null)))).filter(Boolean), open = found.length ? layers.flatMap(({ source }) => source?.files ?? []).filter(({ handle }) => handle) : [];
  for (const old of found) {
    if ((await Promise.all(open.map(({ handle }) => handle.isSameEntry(old)))).includes(true)) throw new Problem(`「${old.name}」は、いま使っているファイルです。名前かフォルダを変えてください。`);
  }
  const sets = [...new Map(found.toReversed().map(({ name }) => [baseName(name), name])).values()].reverse();           // .shp と .dbf の両方があれば、.shp だけを見せる
  return !found.length || askOverwrite(`フォルダ「${folder.name}」に、同じ名前のファイル（${sets.join('、')}）があります。`);
}
/** シェイプファイルのうち、上書きする前に確かめるもの */
export const mainFiles = (name) => [`${name}.shp`, `${name}.dbf`];

/**
 * 新しい一式として書き出す → { source（新しい参照）, loss（失われたものの説明） }（やめたら null）。folder：保存先のフォルダ（フォルダを選べないブラウザでは null。1つの ZIP にまとめて、ダウンロードにする）
 * openLayers：いま開いているレイヤ
 */
async function writeNew(data, folder, title, openLayers) {
  const name = safeName(title);
  if (folder) {
    if (!await mayWrite(folder, mainFiles(name), openLayers.filter((layer) => layer.data !== data))) return null;
    folders.visit(folder);
  }
  const { files, cut, encoding } = build(data);
  const source = folder ? sourceOf(await writeFolder(folder, name, files)) : sourceOf(await download(name, files), { entry: `${name}.shp` });
  Object.assign(data, { extra: '', mixed: false, damage: '', encoding });
  return { source, loss: lossNote(cut, encoding) };
}

/** 書き終えたファイルを、そのデータの元のファイルにする（次の「レイヤ保存」では、何も尋ねずに上書きする） */
function settle(data, source) {
  data.markSaved(source);
  source.files.forEach((file) => ours.add(stamp(file)));
  agreed.add(data);
}

/**
 * 空のシェイプファイル一式を作る → { layer }、{ problem（作れなかった理由） }、null（途中でやめた）
 * folder：保存先（なければ ZIP にまとめる）、epsg：平面直角座標系か 4326、openLayers：いま開いているレイヤ
 */
export async function createShapefile({ folder, name, geometry, fields, epsg, encoding }, openLayers) {
  const data = new FeatureSet({ geometry, fields, features: [], encoding }, epsg);
  try {
    const written = await writeNew(data, folder, name, openLayers);
    if (!written) return null;
    const { source } = written;
    settle(data, source);
    notify('success', 'シェイプファイルを作りました', folder ? `${name}.shp（フォルダ「${folder.name}」）` : savedName(source.files[0]));
    return { layer: new VectorLayer(baseName(source.entry ?? source.files[0].name), data) };
  } catch (error) {
    return { problem: `作れませんでした。${explain(error)}` };
  }
}

/** レイヤを保存する → 保存できたか。openLayers：いま開いているレイヤ */
export async function saveLayer(layer, openLayers) {
  const { data } = layer, obstacle = obstacleOf(data);
  try {
    const way = !obstacle && agreed.has(data) ? 'overwrite' : await askSaveLayer(layer, obstacle);
    if (!way) return false;
    const folder = way === 'folder' ? await chooseFolder() : null;
    if (way === 'folder' && !folder) return false;
    if (way !== 'overwrite' && !isPlane(data.epsg) && data.epsg !== 4326) data.adoptMapCrs();
    const written = way === 'overwrite' ? await overwrite(data) : await writeNew(data, folder, layer.name, openLayers);
    if (!written) return false;
    const { source, loss } = written;
    settle(data, source);
    notify(loss ? 'warning' : 'success', 'レイヤを保存しました', [`${savedName(source.files[0])}　${layer.features.length} 件`, loss]);
    return true;
  } catch (error) {
    notify('error', 'レイヤを保存できませんでした', explain(error));
    return false;
  }
}
