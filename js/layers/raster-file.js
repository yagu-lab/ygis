/** まだレイヤにしていない、ラスタのファイル（解析・変換のツールの入力にする）。調べたのは、大きさ・位置・座標系だけで、値は、使うときに少しずつ読む */
import { kindByName } from './dem-layer.js';

export class RasterFile {
  type = 'file';

  /** found：raster-maker.js の look の結果、source：元ファイルへの参照、origin：ファイルの中身（どちらも open-files.js） */
  constructor(name, { place: { x0, y0, rx, ry }, crs, grid }, source, origin) {
    Object.assign(this, { name, source, origin, x0, y0, rx, ry, w: grid.width, h: grid.height });
    this.grid = { ...grid, step: 1 };
    this.epsg = crs.epsg ?? null;          // 座標系の情報がなければ null
    this.kind = grid.photo ? null : kindByName(name);         // 種類は、名前から分かるときだけ
  }

  /** 範囲 [西, 南, 東, 北]（このファイルの座標系で） */
  get extent() { return [this.x0, this.y0 - this.h * this.ry, this.x0 + this.w * this.rx, this.y0]; }
  get sourceExtent() { return this.extent; }
}
