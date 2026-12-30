/** 時間のかかる繰り返しを、画面を固まらせずに進める */
const BREATH_MS = 60;            // これだけ続けたら、画面の更新のために一息つく

/** 一息つく関数を作る。繰り返しの中で await rest(進み具合に出す文字, 0〜1) と呼ぶと、長く続けていたときだけ、画面の更新を待つ。progress = { onProgress(文字, 0〜1), signal } */
export function breather({ onProgress, signal }) {
  let breath = performance.now();
  return async (text, ratio) => {
    if (performance.now() - breath < BREATH_MS) return;
    onProgress(text, ratio);
    await new Promise((resolve) => { setTimeout(resolve); });
    signal.throwIfAborted();
    breath = performance.now();
  };
}

/** items を順に work(項目, 番号) に渡す。progress：breather と同じ、text：進み具合に出す文字 */
export async function inTurns(items, work, progress, text) {
  const rest = breather(progress);
  for (const [i, item] of items.entries()) {
    work(item, i);
    await rest(`${text}（${i + 1}/${items.length}）`, i / items.length);
  }
}
