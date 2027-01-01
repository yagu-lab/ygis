/**
 * 高さのデータ（.tif）の行を読む Web Worker：広いラスタの読み込み（raster-worker.js）を、何人かで手分けする手伝い。
 *  受け取る：{ file・world・prj・asHeight（raster-source.js の openRaster と同じ。はじめの1回の分を使い続ける）, top, bottom（読む行） }。返す：その行の値の並び
 */
import { serve } from '../core/background.js';
import { heightRows, openRaster, reasonOf } from './raster-source.js';

let source;

serve(async ({ top, bottom, ...order }) => {
  source ??= openRaster(order).then(heightRows);
  const rows = await (await source).read(top, bottom);
  return { value: rows, transfer: [rows.buffer] };
}, reasonOf);
