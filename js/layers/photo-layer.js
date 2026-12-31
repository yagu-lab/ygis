/** 写真レイヤ：空中写真（オルソ画像）や図面など、位置の決まった画像。高さは持たない */
import { LayerNode } from './layer-node.js';

export class PhotoLayer extends LayerNode {
  type = 'photo';
  isRaster = true;

  /** photo：raster-worker.js の結果 { x0, y0（左上の角）, rx, ry（画素の大きさ m）, w, h, chunks, grid（元ファイルの大きさ・間引き）, epsg }、source：元ファイルへの参照、origin：読み込んだファイルの中身（どちらも open-files.js） */
  constructor(name, photo, source, origin) {
    super();
    Object.assign(this, { name, source, origin, data: photo, grid: photo.grid });
    this.epsg = photo.epsg;       // ファイルに座標系の情報がなければ null（読み込み後に選んでもらう）
  }

  get fileName() { return this.source.files[0].name; }

  /** 範囲 [西, 南, 東, 北] */
  get extent() {
    const { x0, y0, rx, ry, w, h } = this.data;
    return [x0, y0 - h * ry, x0 + w * rx, y0];
  }

  /** 画像を共有する、不透明度だけ別のレイヤ */
  duplicate() {
    const { epsg, opacity, credit } = this;
    return Object.assign(new PhotoLayer(this.name, this.data, this.source, this.origin), { epsg, opacity, credit });
  }
}
