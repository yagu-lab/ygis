/** ファイルの保存：保存先を選ぶ画面を開く（対応していないブラウザでは、ダウンロードになる） */

export const safeName = (name) => name.replace(/[\\/:*?"<>|]/g, '_');

/** お知らせに出す、保存したファイルの名前。場所を選べず、ブラウザが「ダウンロード」フォルダに書き出したときは、それも添える */
export const savedName = ({ name, handle }) => (handle ? name : `${name}（「ダウンロード」フォルダ）`);

/** 選ぶ画面を閉じただけのときは、null にする */
export const unlessCancelled = (error) => {
  if (error.name === 'AbortError') return null;
  throw error;
};

/** 保存先を選ぶ → { name, handle }（取り消したときは null）。extension は「.zip」など。near：このファイル（参照）の入っているフォルダを、最初に開く */
export async function chooseTarget(name, description, extension, near = null) {
  const suggestedName = `${safeName(name)}${extension}`;
  if (!window.showSaveFilePicker) return { name: suggestedName, handle: null };
  const handle = await window.showSaveFilePicker({
    id: 'ygis-data', suggestedName, types: [{ description, accept: { 'application/octet-stream': [extension] } }], ...(near && { startIn: near }),
  }).catch(unlessCancelled);
  return handle && { name: handle.name, handle };
}

/** 選んだ保存先に書き込む */
export async function writeTarget({ name, handle }, blob) {
  if (handle) {
    await writeTogether([{ handle, data: blob }]);
    return;
  }
  const url = URL.createObjectURL(blob);
  Object.assign(document.createElement('a'), { href: url, download: name }).click();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}

/** 保存先 target を選んだあとの作業 work(進み具合) を包む。中止や失敗のときに、選んだときにブラウザが作った空のファイルを残さない（target がなければ、何もしない） */
export const saving = (target, work) => async (progress) => {
  try {
    await work(progress);
  } catch (error) {
    const made = await target?.handle?.getFile().catch(() => null);
    if (made?.size === 0) await target.handle.remove?.().catch(() => null);
    throw error;
  }
};

/**
 * 組になっているファイル（.shp・.shx・.dbf など）をまとめて書き込む。targets = [{ handle, data }]
 * 全部を書き終えてから、元のファイルと入れ替える。途中で失敗したら、どのファイルも元のまま残る。
 */
export async function writeTogether(targets) {
  const streams = [];
  try {
    for (const { handle, data } of targets) {
      const stream = await handle.createWritable();
      streams.push(stream);
      await stream.write(data);
    }
  } catch (error) {
    await Promise.allSettled(streams.map((stream) => stream.abort()));
    throw error;
  }
  for (const stream of streams) await stream.close();
}

export const canChooseFolder = () => !!window.showDirectoryPicker;

/** 書き出すフォルダを選ぶ（取り消したときは null） */
export const chooseFolder = () => window.showDirectoryPicker({ id: 'ygis-data', mode: 'readwrite' }).catch(unlessCancelled);

/** フォルダの中に、同じ名前のファイルがあるか */
const existsIn = (folder, name) => folder.getFileHandle(name).then(() => true, () => false);

/**
 * シェイプファイル一式を、フォルダに「name.拡張子」で書き出す。files = { shp, shx, … }（中身のバイト列）
 * → 開き直すための entry の一覧（open-files.js）。途中で失敗したら、新しくできた空のファイルは片づける
 */
export async function writeFolder(folder, name, files) {
  const targets = [], made = [];
  try {
    for (const [ext, data] of Object.entries(files)) {
      const full = `${name}.${ext}`;
      if (!await existsIn(folder, full)) made.push(full);
      targets.push({ handle: await folder.getFileHandle(full, { create: true }), data });
    }
    await writeTogether(targets);
  } catch (error) {
    for (const full of made) await folder.removeEntry(full).catch(() => null);
    throw error;
  }
  for (const ext of STALE) await folder.removeEntry(`${name}.${ext}`).catch(() => null);
  return Promise.all(targets.map(async ({ handle }) => ({ handle, file: await handle.getFile() })));
}

/** ほかの GIS が作る検索用の索引。図形を書き換えると中身が合わなくなり、地物が消えたように見えるので、取り除く */
export const STALE = ['qix', 'sbn', 'sbx'];
