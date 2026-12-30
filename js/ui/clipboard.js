/** クリップボードへのコピー */
import { notify } from './messages.js';

/** 表計算ソフトに貼り付けられる形（タブ区切り） */
export const rowsText = (rows) => rows.map((row) => row.join('\t')).join('\n');

/** 文字をクリップボードに入れる → 入れられたか */
export const putText = (text) => navigator.clipboard.writeText(text).then(() => true, () => false);

/** 表をコピーして、結果を知らせる */
export async function copyRows(rows) {
  if (await putText(rowsText(rows))) notify('success', 'コピーしました');
  else notify('warning', 'コピーできませんでした', 'ブラウザの設定で、クリップボードを許可してください。');
}
