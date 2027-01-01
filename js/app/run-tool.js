/** 解析・変換のツールを動かす：設定を尋ね、選ばれた場所に書き出し、書き出したファイルをレイヤに加える（書き出すだけのツールもある。ツールの書き方は js/processing/index.js） */
import { download } from '../io/export-layer.js';
import { folders } from '../io/folders.js';
import { baseName } from '../io/open-files.js';
import { chooseTarget, savedName, safeName, saving, writeFolder, writeTarget } from '../io/save-file.js';
import { zip } from '../io/zip.js';
import { TOOLS } from '../processing/index.js';
import { notify } from '../ui/messages.js';
import { askTool } from '../ui/tool-dialog.js';
import { overlapNote } from './load-news.js';
import { lossNote, mainFiles, mayWrite } from './save-layer.js';

const MOST_TITLES = 3;                           // お知らせに並べる、ファイルの名前の数
/** ファイルに書き出すだけで、レイヤには加えないか */
const isExportOf = ({ isExport = false }, values, project) => (typeof isExport === 'function' ? isExport(values, project) : isExport);
const isShapefile = (files) => 'shp' in files;
const titleOf = ({ name, files }) => `${name}.${Object.keys(files)[0]}`;
/** レイヤ layer のすぐ下（もう無ければ、いつもの場所） */
const below = (layer) => (layer?.parent ? { parent: layer.parent, index: layer.parent.children.indexOf(layer) + 1 } : null);

/** 書き出したファイルを、レイヤに加える → 加えたレイヤの一覧 */
async function addLayers(sets, folder, { project, loader }) {
  const added = [];
  for (const { name, files, style, kind, expanded, under } of sets) {
    const [layer] = await loader.open(folder ? await writeFolder(folder, name, files) : await download(name, files), { quiet: true, place: below(under), kind });
    if (!layer) continue;
    if (expanded) layer.expanded = true;
    if (style) project.setStyle(layer, structuredClone(style));
    added.push(layer);
  }
  return added;
}

/** ファイルを書き出すだけにする：場所と名前を選んであれば target、フォルダなら folder に。どちらも選べないブラウザでは、ダウンロードする（いくつもあれば、1つの ZIP にまとめる） → 保存したファイル { name, handle }（フォルダのときは null） */
async function saveFiles(sets, name, target, folder) {
  if (folder) {
    for (const set of sets) await writeFolder(folder, set.name, set.files);
    return null;
  }
  if (target) {
    await writeTarget(target, new Blob(Object.values(sets[0].files)));
    return target;
  }
  if (sets.length === 1) return { name: (await download(sets[0].name, sets[0].files))[0].file.name };
  const saved = { name: `${name}.zip` }, entries = sets.flatMap((set) => Object.entries(set.files).map(([ext, data]) => [`${set.name}.${ext}`, data]));
  await writeTarget(saved, await zip(await Promise.all(entries.map(async ([full, data]) => ({ name: full, bytes: new Uint8Array(await new Blob([data]).arrayBuffer()) })))));
  return saved;
}

/**
 * ツールを動かす → 書き出したか（レイヤに加えるツールなら、加えたか）。
 * begin(失敗したときの見出し, 作業({ onProgress, signal }))：進み具合と中止ボタンを出しながら作業する（main.js）、given：設定の小窓に、はじめから入れておく値 { 欄の id: 値 }
 */
export async function runTool(tool, app, given = {}) {
  const { project, selection, loader, begin } = app, answer = await askTool(tool, { project, selection, given, open: (...order) => loader.readAside(...order) });
  if (!answer) return false;
  const { values, folder } = answer, isExport = isExportOf(tool, values, project), used = Object.values(values).flatMap((value) => value?.layers ?? []);         // used：もとのデータ。その上には、書き出さない
  const kind = tool.single?.(values), target = kind ? await chooseTarget(values.name, ...kind) : null;
  if (kind && !target) return false;
  const name = target ? baseName(target.name) : safeName(values.name);

  let isDone = false;
  await begin(`「${tool.label}」ができませんでした`, saving(target, async (progress) => {
    const { sets, summary, warning } = await tool.run({ ...values, name }, { ...progress, project }), named = sets.map((set) => ({ ...set, name: set.name ? safeName(set.name) : `${name}${set.suffix ?? ''}` }));
    const titles = named.map(titleOf), list = titles.slice(0, MOST_TITLES).join('、') + (titles.length > MOST_TITLES ? ' など' : '');
    if (folder && !await mayWrite(folder, named.flatMap((set, i) => (isShapefile(set.files) ? mainFiles(set.name) : [titles[i]])), [...project.layers, ...used])) return;
    progress.signal.throwIfAborted();
    progress.onProgress('ファイルを書き込んでいます', 0.95);
    if (folder) folders.visit(folder);
    const saved = isExport ? await saveFiles(named, name, target, folder) : null, added = isExport ? [] : await addLayers(named, folder, app);
    isDone = isExport || added.length > 0;
    if (!isDone) return;
    const cautions = [warning, lossNote([...new Set(sets.flatMap(({ cut = [] }) => cut))], 'utf-8')].filter(Boolean);
    notify(cautions.length ? 'warning' : 'success', `「${tool.label}」が終わりました`,
      [`${folder ? `${list}（フォルダ「${folder.name}」）` : savedName(saved ?? { name: list })}　${summary}`, ...cautions, ...new Set(added.map((layer) => overlapNote(layer, project)))]);
  }));
  return isDone;
}

/** 一覧のツールを、コマンドとして登録する（メニュー・ツールバー・ツールボックスから呼べるようになる） */
export function registerToolCommands(app) {
  for (const tool of TOOLS) {
    const { id, label, icon, hint, obstacle, given } = tool;
    app.commands.register(id, { label: `${label}…`, short: label, icon, hint, enabled: () => !obstacle?.(app.project), run: () => runTool(tool, app, given?.(app.project)) });
  }
}
