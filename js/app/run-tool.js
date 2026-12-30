/** 解析・変換のツールを動かす：設定を尋ね、選ばれた場所に書き出し、書き出したファイルをレイヤに加える（書き出すだけのツールもある。ツールの書き方は js/processing/index.js） */
import { download } from '../io/export-layer.js';
import { folders } from '../io/folders.js';
import { baseName } from '../io/open-files.js';
import { canChooseFolder, chooseFolder, chooseTarget, savedName, safeName, saving, writeFolder, writeTarget } from '../io/save-file.js';
import { zip } from '../io/zip.js';
import { TOOLS } from '../processing/index.js';
import { notify } from '../ui/messages.js';
import { askTool } from '../ui/tool-dialog.js';
import { mainFiles, mayWrite, tellLoss } from './save-layer.js';

const MOST_TITLES = 3;                           // お知らせに並べる、ファイルの名前の数
const isShapefile = (files) => 'shp' in files;
const titleOf = ({ name, files }) => `${name}.${Object.keys(files)[0]}`;
/** レイヤ layer のすぐ下（もう無ければ、いつもの場所） */
const below = (layer) => (layer?.parent ? { parent: layer.parent, index: layer.parent.children.indexOf(layer) + 1 } : null);

/** 書き出したファイルを、レイヤに加える → 加えたか */
async function addLayers(sets, folder, { project, loader }) {
  let isDone = false;
  for (const { name, files, style, expanded, under } of sets) {
    const [layer] = await loader.open(folder ? await writeFolder(folder, name, files) : await download(name, files), { quiet: true, place: below(under) });
    if (!layer) continue;
    if (expanded) layer.expanded = true;
    if (style) project.setStyle(layer, style);
    isDone = true;
  }
  return isDone;
}

/** ファイルを書き出すだけにする（1つのファイルなら target、いくつもあるなら folder に。フォルダを選べないブラウザでは、1つの ZIP にまとめる） → 保存したファイル { name, handle }（フォルダのときは null） */
async function saveFiles(sets, name, target, folder) {
  if (folder) {
    for (const set of sets) await writeFolder(folder, set.name, set.files);
    return null;
  }
  const saved = target ?? { name: `${name}.zip`, handle: null };
  await writeTarget(saved, target ? new Blob(Object.values(sets[0].files)) : await zip(sets.map((set) => ({ name: titleOf(set), bytes: new TextEncoder().encode(Object.values(set.files)[0]) }))));
  return saved;
}

/**
 * ツールを動かす → 書き出したか（レイヤに加えるツールなら、加えたか）。
 * begin(失敗したときの見出し, 作業({ onProgress, signal }))：進み具合と中止ボタンを出しながら作業する（main.js）
 */
export async function runTool(tool, app) {
  const { project, selection, loader, begin } = app, values = await askTool(tool, { project, selection, open: (what, progress) => loader.readAside(what, progress) });
  if (!values) return false;
  const kind = tool.single?.(values), target = kind ? await chooseTarget(values.name, ...kind) : null, folder = !kind && canChooseFolder() ? await chooseFolder() : null;
  if (kind ? !target : canChooseFolder() && !folder) return false;
  const name = target ? baseName(target.name) : safeName(values.name);

  let isDone = false;
  await begin(`「${tool.label}」ができませんでした`, saving(target, async (progress) => {
    const { sets, summary, warning } = await tool.run({ ...values, name }, { ...progress, project }), named = sets.map((set) => ({ ...set, name: `${name}${set.suffix ?? ''}` }));
    const titles = named.map(titleOf), list = titles.slice(0, MOST_TITLES).join('、') + (titles.length > MOST_TITLES ? ' など' : '');
    if (folder && !await mayWrite(folder, named.flatMap((set, i) => (isShapefile(set.files) ? mainFiles(set.name) : [titles[i]])), project.layers)) return;
    progress.signal.throwIfAborted();
    progress.onProgress('ファイルを書き込んでいます', 0.95);
    if (folder) folders.visit(folder);
    const saved = tool.isExport ? await saveFiles(named, name, target, folder) : null;
    isDone = tool.isExport || await addLayers(named, folder, app);
    if (!isDone) return;
    notify('success', `「${tool.label}」が終わりました`, `${folder ? `${list}（フォルダ「${folder.name}」）` : savedName(saved ?? { name: list })}　${summary}`);
    if (warning) notify('warning', ...warning);
    tellLoss([...new Set(sets.flatMap(({ cut = [] }) => cut))], 'utf-8');
  }));
  return isDone;
}

/** 一覧のツールを、コマンドとして登録する（メニュー・ツールバー・ツールボックスから呼べるようになる） */
export function registerToolCommands(app) {
  for (const tool of TOOLS) {
    const { id, label, icon, hint, obstacle } = tool;
    app.commands.register(id, { label: `${label}…`, short: label, icon, hint, enabled: () => !obstacle?.(app.project), run: () => runTool(tool, app) });
  }
}
