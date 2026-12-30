/** シェイプファイル一式の「保存先」のフォルダと「ファイル名」の欄（「新規シェイプファイルレイヤ」と「名前を付けてエクスポート」で共通） */
import { canChooseFolder, chooseFolder, safeName } from '../io/save-file.js';
import { h } from './dom.js';

let folder = null;                     // 前に選んだ保存先。次に画面を開いたときも、はじめに選んでおく（アプリを閉じるまで）

/** title：はじめに入れておくファイル名 → { nodes, input（ファイル名の入力欄）, name, folder（フォルダを選べないブラウザでは null）, settle() } */
export function savePlace(title) {
  const input = h('input', { type: 'text', value: safeName(title), autocomplete: 'off', spellcheck: false, 'aria-label': 'ファイル名' }), label = h('span.folder-name');
  const show = () => { label.textContent = folder ? `📁 ${folder.name}` : '未選択'; };
  const choose = async () => {
    folder = await chooseFolder() ?? folder;
    show();
  };
  show();
  return {
    input,
    nodes: [
      h('div.field', {}, '保存先', canChooseFolder() ? h('div.folder-row', {}, h('button', { type: 'button', onclick: choose }, 'フォルダを選ぶ…'), label)
        : h('span.folder-name', {}, '「ダウンロード」フォルダ（ZIP）')),
      h('div.field', {}, 'ファイル名', h('div.file-name', {}, input, '.shp')),
    ],
    /** 入れてあるファイル名（拡張子と、使えない文字を除いたもの） */
    get name() { return safeName(input.value.trim().replace(/\.shp$/i, '')); },
    get folder() { return folder; },
    /** 保存先がまだなら、ここで選んでもらう → 書き出しに進めるか */
    async settle() {
      if (canChooseFolder() && !folder) await choose();
      return !canChooseFolder() || !!folder;
    },
  };
}
