/** 解析・変換のツールの入力欄に添える、「ファイル…」のボタンと、読み込んでいる間の表示 */
import { explain } from '../core/problem.js';
import { h } from './dom.js';

/**
 * file：選べるファイルの種類、options：選び方（どちらも loader.js の readAside）、text：ボタンの文字、onPicked(レイヤの一覧)：読み込めたとき（何も選ばなければ、呼ばない）
 * → { button, status（読み込みの進み具合か、読み込めない理由）, tell(文字)：status に出す, problem() → まだ使えない理由, close()：小窓を閉じたとき }
 */
export function filePicker({ file, text = 'ファイル…', ...options }, { open, changed }, onPicked) {
  const status = h('span.small', { role: 'status' }), leaving = new AbortController();
  let reading = false;
  const tell = (message, isTrouble = false) => { status.textContent = message; status.classList.toggle('problem', isTrouble); };
  const pick = async () => {
    if (reading) return;
    reading = true;
    tell('');
    try {
      const layers = await open(file, { signal: leaving.signal, onProgress: (message, ratio) => tell(`${message}（${Math.round(ratio * 100)}%）`) }, options);
      if (layers.length) onPicked(layers);
      tell(layers.map(({ data }) => data?.damage).filter(Boolean).join('\n'));
    } catch (error) {
      if (error.name === 'AbortError') return;
      tell(explain(error), true);                             // 前に選んであったものは、そのまま使える
    } finally {
      reading = false;
    }
    changed();
  };
  return { button: h('button', { type: 'button', onclick: pick }, text), status, tell, problem: () => (reading ? 'ファイルを読み込んでいます。' : ''), close: () => leaving.abort() };
}
