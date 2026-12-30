/** スタイルファイル（.yml・.qml）の保存・読み込みと、データと同じ名前のスタイルファイルを、読み込むときに自動で使う処理 */
import { explain, Problem } from '../core/problem.js';
import { folders } from '../io/folders.js';
import { baseName, pickFiles, UNREADABLE } from '../io/open-files.js';
import { encodeQml } from '../io/qml.js';
import { chooseTarget, writeTarget } from '../io/save-file.js';
import { encodeStyle, fitLook, readStyleFile } from '../io/style-file.js';

const NOT_OURS = 'YGIS のスタイルファイル（.yml）か、QGIS のスタイルファイル（.qml）を選んでください。';
/** 元のデータのファイルの名前（ZIP の中のものなら、その名前）から、拡張子を除いたもの */
const dataName = ({ source, fileName }) => baseName(source.entry ?? fileName);
const homeOf = ({ source }) => source.files[0].handle ?? null;

/** 見た目の記録を、レイヤに付ける → 直したことの説明。project があれば、地図に知らせる（まだ加えていないレイヤなら、省く） */
function dress(layer, look, project = null) {
  const { style, opacity, notes } = fitLook(layer, look);
  if (style?.categorized || style?.graded) layer.expanded = true;                  // 凡例を、レイヤパネルに開いて見せる
  if (project) {
    project.setStyle(layer, style);
    project.setDisplay(layer, { opacity });
  } else {
    Object.assign(layer.style ?? {}, style);
    layer.opacity = opacity;
  }
  return notes;
}

/** 保存先を選んで書き込む。report(種類, 題, 説明)：結果の知らせ方（ui/messages.js の notify と同じ形） */
async function save(layer, report, { extension, description, text, notes = [], kind = 'success' }) {
  try {
    const target = await chooseTarget(dataName(layer), description, extension, homeOf(layer));
    if (!target) return;
    await writeTarget(target, new Blob([text]));
    const isSame = baseName(target.name).normalize('NFC') === dataName(layer).normalize('NFC');
    report(kind, `スタイルを保存しました（${target.name}）`, [...notes,
      isSame ? 'データと同じフォルダに置くと、次から自動で使います' : `自動で使うには、データと同じ名前（${dataName(layer)}${extension}）にしてください`]);
  } catch (error) {
    report('error', 'スタイルを保存できませんでした', explain(error));
  }
}

export const saveStyle = (layer, report) => save(layer, report, { extension: '.yml', description: 'YGIS のスタイルファイル', text: encodeStyle(layer) });

/** QGIS で読める形で書き出す */
export function saveQml(layer, report) {
  const { text, notes } = encodeQml(layer);
  return save(layer, report, { extension: '.qml', description: 'QGIS のスタイルファイル', text, notes, kind: notes.length ? 'info' : 'success' });
}

/** スタイルファイルを選んで、レイヤに付ける */
export async function loadStyle(layer, report, project) {
  const [entry] = await pickFiles('style', homeOf(layer));
  if (!entry) return;
  const { name } = entry.file;
  try {
    const look = await readStyleFile(entry.file);
    if (!look) throw new Problem(NOT_OURS);
    const notes = dress(layer, look, project);
    report(notes.length ? 'info' : 'success', `「${name}」を読み込みました`, notes);
  } catch (error) {
    report('error', `「${name}」は使えませんでした`, explain(error, UNREADABLE));
  }
}

/** データと同じ名前のスタイルファイル [.yml, .qml]（一緒に受け取ったもの。なければ、登録済みのフォルダの中から探す） */
async function stylesFor({ parts, source, file }, known) {
  const { handle } = source.files[0], found = known || parts.yml || parts.qml || !handle ? parts : await folders.stylesBeside(handle, file.name);
  return [found.yml, found.qml].filter(Boolean);
}

/**
 * データ job（open-files.js）と同じ名前のスタイルファイルがあれば、読む → { name, look }（なければ null。壊れていれば { name, trouble }）。.yml を先に見る。
 * known：同じフォルダの中は、もう確かめたか
 */
export async function findLook(job, known) {
  let broken = null;
  for (const file of await stylesFor(job, known)) {
    try {
      const look = await readStyleFile(file);
      if (look) return { name: file.name, look };                 // 同じ拡張子の、別のソフトのファイルなら、次を見る
    } catch (error) { broken ??= { name: file.name, trouble: explain(error, UNREADABLE) }; }
  }
  return broken;
}

/** findLook で見つけたものを、読み込んだばかりのレイヤに付ける → 知らせる内容 { notes, isWarning } */
export function applyLook(layer, found) {
  const { name, look, trouble } = found ?? {}, isForOther = layer.data?.mixed && look?.geometry && look.geometry !== layer.geometry;      // 点・線・面の混ざった GeoJSON では、合う種類のレイヤにだけ使う
  if (!found || isForOther) return { notes: [], isWarning: false };
  try {
    if (trouble) throw new Problem(trouble);
    return { notes: [`スタイルファイル「${name}」を使っています`, ...dress(layer, look)], isWarning: false };
  } catch (error) {
    return { notes: [`スタイルファイル「${name}」は使えません（${explain(error, UNREADABLE)}）`], isWarning: true };
  }
}
