/** 描く形を作る裏側の作業係（shape-worker.js）。いくつかを並べて使い回し、しばらく仕事がなければ片づけて、メモリを返す */
import { ask } from '../core/background.js';
import { clamp } from '../core/format.js';
import { partsToMove } from './vector-shapes.js';

const MOST = clamp((navigator.hardwareConcurrency ?? 4) - 1, 1, 4);       // 並べる数（画面を動かす分は、残しておく）
const QUEUE = 2;                       // 1つの係に、続けて頼んでおく数
const REST_MS = 10000;                 // これだけ仕事がなければ、片づける
const QUIET = { onProgress() {}, signal: new AbortController().signal };

const crew = [];                       // { worker（まだいないか、失敗して片づけたら null）, jobs（頼んである数）, last（最後に頼んだ仕事） }
let resting = 0;

/** いま、あといくつ頼めるか */
export const room = () => MOST * QUEUE - crew.reduce((sum, { jobs }) => sum + jobs, 0);

function rest(member) {
  member.worker?.terminate();
  member.worker = null;
}

/** 形を作ってもらう → vector-shapes.js の shapeOf の結果 */
export async function makeShape(loops, options) {
  clearTimeout(resting);
  let member = crew.toSorted((a, b) => a.jobs - b.jobs)[0];
  if (!member || (member.jobs && crew.length < MOST)) crew.push(member = { worker: null, jobs: 0, last: Promise.resolve() });
  member.jobs++;
  const before = member.last, job = member.last = before.catch(() => {}).then(() => {
    member.worker ??= new Worker(new URL('./shape-worker.js', import.meta.url), { type: 'module' });
    return ask(member.worker, { loops, options }, QUIET, { transfer: partsToMove({ line: loops }), keeps: true });
  });
  try {
    return await job;
  } catch (error) {
    rest(member);                      // 次の仕事は、新しい係に頼む
    throw error;
  } finally {
    member.jobs--;
    if (crew.every(({ jobs }) => !jobs)) {
      clearTimeout(resting);
      resting = setTimeout(() => crew.forEach(rest), REST_MS);
    }
  }
}
