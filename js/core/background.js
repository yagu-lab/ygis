/**
 * 時間のかかる計算を、裏側（Web Worker）に頼むための約束ごと。頼む側は ask、受ける側は serve を使う。
 *  頼む側 → 受ける側：仕事の内容 ／ { type: 'answer', id, value }（尋ねられたことの答え）
 *  受ける側 → 頼む側：{ type: 'progress', text, ratio } ／ { type: 'ask', id, question } → { type: 'done', value } か { type: 'error', message, … }
 */
import { explain, Problem } from './problem.js';

/**
 * 1つの仕事を頼む → 結果。worker は、終わったら片づけて、作業用のメモリをすぐに返す（keeps なら片づけず、続けて次の仕事を頼める）。
 * progress = { onProgress(文字, 0〜1), signal }、transfer：写さずに渡すもの、
 * answer(尋ねられたこと) → 値の表（受ける側が ask で尋ねてきたときに答える関数。答えは、写さずに渡す）
 */
export async function ask(worker, order, { onProgress, signal }, { transfer = [], answer, keeps = false } = {}) {
  let stop;
  try {
    signal.throwIfAborted();
    return await new Promise((resolve, reject) => {
      stop = () => reject(signal.reason);
      signal.addEventListener('abort', stop);
      worker.onerror = () => reject(new Problem('計算を始められませんでした。ページを再読み込みしてください。'));
      worker.onmessage = async ({ data }) => {
        const { type, value, text, ratio, id, question, message, ...rest } = data;
        if (type === 'progress') onProgress(text, ratio);
        else if (type === 'done') resolve(value);
        else if (type === 'error') reject(Object.assign(new Problem(message), rest));
        else {
          const table = answer(question);
          worker.postMessage({ type: 'answer', id, value: table }, [table.buffer]);
        }
      };
      worker.postMessage(order, transfer);
    });
  } finally {
    signal.removeEventListener('abort', stop);
    if (!keeps) worker.terminate();
  }
}

/** いくつかの段階に分かれた作業の、進み具合の from〜to の分を受け持つもの */
export const stage = ({ onProgress, signal }, from, to) => ({ signal, onProgress: (text, ratio) => onProgress(text, from + (to - from) * ratio) });

/**
 * 頼まれた仕事をする（Web Worker の中で、1度だけ呼ぶ。仕事は、頼まれるたびにする）。
 * work(仕事の内容, { report(文字, 0〜1), ask(尋ねること) → 答え }) → { value（結果）, transfer（写さずに渡すもの。省ける） }
 * reasonOf(エラー) → 画面に出す理由。エラーに付けた印 marks（{ 名前: 値 }）も、頼んだ側に渡る
 */
export function serve(work, reasonOf = explain) {
  const waiting = new Map(), post = (message, transfer) => self.postMessage(message, transfer);
  const tools = {
    report: (text, ratio) => post({ type: 'progress', text, ratio }),
    ask: (question) => new Promise((resolve) => { waiting.set(waiting.size, resolve); post({ type: 'ask', id: waiting.size - 1, question }); }),
  };
  self.onmessage = async ({ data }) => {
    if (data.type === 'answer') { waiting.get(data.id)(data.value); return; }
    try {
      const { value, transfer = [] } = await work(data, tools);
      post({ type: 'done', value }, transfer);
    } catch (error) {
      post({ type: 'error', ...error.marks, message: reasonOf(error) });
    }
  };
}
