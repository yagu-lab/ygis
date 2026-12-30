/** 写真レイヤの描画：切り分けた画像を、1枚ずつ地面に貼る */
import * as THREE from '../../lib/three.min.js';
import { ImagePainter } from './image-painter.js';

const textures = new Map();       // 写真 → { list, users }。複製したレイヤどうしで、グラフィック機能のメモリを共有する

function borrowTextures(photo) {
  if (!textures.has(photo)) {
    textures.set(photo, { users: 0, list: photo.chunks.map(({ bitmap }) => {
      const texture = new THREE.Texture(bitmap);
      Object.assign(texture, { flipY: false, minFilter: THREE.LinearMipmapLinearFilter, anisotropy: 8, needsUpdate: true });
      return texture;
    }) });
  }
  const entry = textures.get(photo);
  entry.users++;
  return entry.list;
}

function returnTextures(photo) {
  const entry = textures.get(photo);
  if (--entry.users) return;
  entry.list.forEach((texture) => texture.dispose());
  textures.delete(photo);
}

export class PhotoPainter extends ImagePainter {
  /** origin：描画用の座標の原点 */
  constructor(layer, { origin }) {
    super(layer);
    const { data } = layer, { x0, y0, rx, ry, chunks } = data;
    this.images = borrowTextures(data).map((texture, i) => {
      const { x, y, w, h } = chunks[i], left = x0 + x * rx - origin.e, top = origin.n - y0 + y * ry, width = w * rx, height = h * ry, size = Math.max(width, height);
      return { texture, tile: { key: i, box: [left, top, left + width, top + height], center: [left + width / 2, top + height / 2], size, fit: Float32Array.of(0.5, 0.5, size / width, 0, 0, size / height, 0, 0, 0, 0, 0, 0) } };
    });
  }

  update(view, terrains) {
    const [x0, z0, x1, z1] = view.box, isSeen = view.flat ? (b) => b[0] < x1 && b[2] > x0 && b[1] < z1 && b[3] > z0 : view.isVisible;
    this.paint(view, terrains, this.images.filter(({ tile }) => isSeen(tile.box)));
  }

  shapeOf({ box: [x0, z0, x1, z1] }) {
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.Float32BufferAttribute([x0, 0, z0, x1, 0, z0, x0, 0, z1, x1, 0, z1], 3));
    geometry.setAttribute('uv', new THREE.Float32BufferAttribute([0, 0, 1, 0, 0, 1, 1, 1], 2));
    geometry.setIndex([0, 2, 1, 1, 2, 3]);
    return geometry;
  }

  fitOf({ fit }) { return fit; }

  dispose() {
    super.dispose();
    returnTextures(this.layer.data);
  }
}
