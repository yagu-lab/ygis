/** 表のレイヤ：座標のない CSV など。地図には何も描かず、属性テーブルで見たり、「テーブル結合」の相手にしたりする */
import { LayerNode } from './layer-node.js';

export class TableLayer extends LayerNode {
  type = 'table';
  extent = null;

  /** data = { fields, features：[{ values }], encoding, source（元ファイルへの参照。open-files.js）, decode（FeatureSet と同じ） } */
  constructor(name, data) {
    super();
    Object.assign(this, { name, data });
  }

  get shown() { return true; }                      // 地図に出ないので、表示・非表示の区別がない
  get fields() { return this.data.fields; }
  get features() { return this.data.features; }
  get source() { return this.data.source; }
  get fileName() { return this.source.files[0].name; }

  duplicate() { return new TableLayer(this.name, this.data); }
}
