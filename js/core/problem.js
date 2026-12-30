/** エラーの扱い（アプリ共通）：利用者に見せる理由と、開発用の記録を分ける */

/** 原因の分かっている失敗（壊れたファイル・対応していない形式・入力の間違いなど）。文は、そのまま画面に出す */
export class Problem extends Error {}

/** ブラウザが出すエラーの名前 → 理由 */
const CAUSES = {
  NoModificationAllowedError: 'ほかのソフト（QGIS など）がファイルを使っています。閉じてから、もう一度お試しください。',
  NotAllowedError: 'ファイルを使う許可がありません。',
  NotFoundError: 'ファイルが見つかりません。移動・削除されていないか確認してください。',
  NotReadableError: 'ファイルを読み取れません。移動・削除されていないか確認してください。',
  QuotaExceededError: '空き容量が足りません。',
};
const NO_MEMORY = 'メモリが足りません。範囲を小さくするか、ほかのタブやソフトを閉じてから、もう一度お試しください。';

export const isMemoryError = ({ message }) => /allocation|memory|array length/i.test(message);

/** エラー → 画面に出す理由。想定していないものは、開発用の記録（コンソール）に残して、fallback を返す */
export function explain(error, fallback = '想定外のエラーです。') {
  if (error instanceof Problem) return error.message;
  if (CAUSES[error.name]) return CAUSES[error.name];
  console.error(error);
  return isMemoryError(error) ? NO_MEMORY : fallback;
}
