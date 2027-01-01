/** 書き出す場所の欄：保存先のフォルダ（解析・変換のツール、「新規シェイプファイルレイヤ」、「名前を付けてエクスポート」で共通）と、シェイプファイルの名前 */
import { canChooseFolder, chooseFolder, safeName } from '../io/save-file.js';
import { h } from './dom.js';
import { info } from './info.js';

/** フォルダを選ぶ画面（ブラウザのもの）の、分かりにくい所の説明 */
export const PICKING = '開いた画面では、一覧でフォルダを1つ選んだだけでも、ダブルクリックで中に入ってからでも、同じフォルダに決まります。';

let folder = null;                     // 前に選んだ保存先。次に画面を開いたときも、はじめに選んでおく（アプリを閉じるまで）

/** 「保存先」の欄 → { node, folder（まだなら null。フォルダを選べないブラウザでも null）, settle() } */
export function folderField() {
  const label = h('span.folder-name'), choose = async () => {
    folder = await chooseFolder() ?? folder;
    show();
  };
  const show = () => { label.textContent = folder ? `📁 ${folder.name}` : '未選択'; };
  show();
  return {
    node: h('div.field', {}, h('div.with-info', {}, '保存先のフォルダ', info('保存先のフォルダ', PICKING, '決まったフォルダの名前が、📁 のうしろに出ます。ファイルは、このフォルダの中に書き出します。', '選んだフォルダは、YGIS を閉じるまで覚えておき、次の書き出しでも使います。')),
      h('div.folder-row', {}, h('button', { type: 'button', onclick: choose }, 'フォルダを選ぶ…'), label)),
    get folder() { return folder; },
    /** 保存先がまだなら、ここで選んでもらう → 書き出しに進めるか */
    async settle() {
      if (!folder) await choose();
      return !!folder;
    },
  };
}

/** シェイプファイル一式の、保存先とファイル名の欄。title：はじめに入れておくファイル名 → { nodes, input（ファイル名の入力欄）, name, folder（フォルダを選べないブラウザでは null）, settle() } */
export function savePlace(title) {
  const input = h('input', { type: 'text', value: safeName(title), autocomplete: 'off', spellcheck: false, 'aria-label': 'ファイル名' }), place = canChooseFolder() ? folderField() : null;
  return {
    input,
    nodes: [
      place?.node ?? h('div.field', {}, '保存先', h('span.folder-name', {}, '「ダウンロード」フォルダ（ZIP）')),
      h('div.field', {}, 'ファイル名', h('div.file-name', {}, input, '.shp')),
    ],
    /** 入れてあるファイル名（拡張子と、使えない文字を除いたもの） */
    get name() { return safeName(input.value.trim().replace(/\.shp$/i, '')); },
    get folder() { return place?.folder ?? null; },
    settle: async () => !place || place.settle(),
  };
}
