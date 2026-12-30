/** 背景図レイヤ（XYZ タイル）。connection = { name, url, min, max（ズームの範囲）, credit（出典） } */
import { LayerNode } from './layer-node.js';

export class TileLayer extends LayerNode {
  type = 'tile';
  extent = null;                  // 世界中を覆うので、範囲は持たない
  trouble = '';                   // 読み込めないときの理由（レイヤパネルに ⚠ を出す）

  constructor({ name, url, min, max, credit }) {
    super();
    Object.assign(this, { name, url, min, max, credit });
  }

  get fileName() { return this.url; }

  duplicate() { return Object.assign(new TileLayer(this), { opacity: this.opacity }); }
}

/** タイルの URL を作る。{z}{x}{y} のほか、上下が逆の {-y} と、{q}（クアッドキー）に対応 */
export function tileUrl(template, z, x, y) {
  const quad = () => Array.from({ length: z }, (_, i) => ((x >> (z - 1 - i)) & 1) + ((y >> (z - 1 - i)) & 1) * 2).join('');
  return template.replaceAll('{z}', z).replaceAll('{x}', x).replaceAll('{y}', y).replaceAll('{-y}', 2 ** z - 1 - y).replaceAll('{q}', quad);
}
