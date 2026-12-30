/** 背景図レイヤ（XYZ タイル）の描画。細かいタイルが届くまでは、届いている粗いタイルの一部を拡大して代わりに使う */
import * as THREE from '../../lib/three.min.js';
import { tileUrl } from '../layers/tile-layer.js';
import { ImagePainter } from './image-painter.js';
import { meshIndex } from './tile-grid.js';

const TILE_PX = 362;              // タイル（256px）が、画面でこれより大きくなったら1段細かくする

export class TilePainter extends ImagePainter {
  fades = true;

  /** store：TileStore、grid：TileGrid */
  constructor(layer, { store, grid }) {
    super(layer);
    Object.assign(this, { store, grid });
  }

  /** view・terrains は image-painter.js の paint と同じ → 取り寄せの具合 { ready, failed, waiting }（枚数） */
  update(view, terrains) {
    const { layer, grid } = this, { sharp } = view;
    const tiles = view.flat ? grid.cover(view.box, Math.min(layer.max, Math.max(layer.min, grid.zoomFor(view.metersPerPixel, sharp)))) : grid.coverScene(view.region.box, {
      min: layer.min, max: layer.max, limit: TILE_PX / sharp, isVisible: view.isVisible, sizeOnScreen: view.sizeOnScreen,
    });
    const center = view.focus, tally = { ready: 0, failed: 0, waiting: 0 };
    this.paint(view, terrains, tiles.map((tile) => ({ tile, ...this.#image(tile, Math.hypot(tile.center[0] - center.x, tile.center[1] - center.z) / tile.size, tally) }))
      .filter((item) => item.texture));
    return tally;
  }

  shapeOf(tile) {
    const { position, uv } = this.grid.mesh(tile), geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(position, 3));
    geometry.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
    geometry.setIndex(meshIndex);
    return geometry;
  }

  fitOf(tile) { return this.grid.fit(tile); }

  /** タイルに使う画像と、その中で使う範囲。まだ届いていなければ、親のタイルをさかのぼって探す */
  #image(tile, priority, tally) {
    const { layer, store } = this;
    let { z, x, y } = tile;
    const entry = store.want(tileUrl(layer.url, z, x, y), priority);
    tally[entry.state === 'ready' || entry.state === 'empty' ? 'ready' : entry.state === 'failed' ? 'failed' : 'waiting']++;
    if (entry.state === 'ready') return { texture: entry.texture };
    const window = [0, 0, 1];
    for (let missing = entry.state === 'empty'; z > layer.min;) {
      window[0] = (window[0] + (x & 1)) / 2;
      window[1] = (window[1] + (y & 1)) / 2;
      window[2] /= 2;
      z--; x >>= 1; y >>= 1;
      const url = tileUrl(layer.url, z, x, y);
      const texture = store.peek(url);
      if (texture) return { texture, window };
      // 配信元に細かいタイルがない場所では、1段ずつ粗いタイルを取り寄せる
      if (missing) {
        const { state } = store.want(url, priority + 1);
        missing = state === 'empty';
        if (state === 'waiting' || state === 'loading') tally.waiting++;
      }
    }
    return { texture: null };
  }
}
