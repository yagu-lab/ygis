/** 線と面の、描く形を作る Web Worker（shape-pool.js から頼む）。受け取る：{ loops, options }（vector-shapes.js の shapeOf の引数）→ 返す：shapeOf の結果 */
import { serve } from '../core/background.js';
import { partsToMove, shapeOf } from './vector-shapes.js';

serve(({ loops, options }) => {
  const value = shapeOf(loops, options);
  return { value, transfer: partsToMove(value) };
});
