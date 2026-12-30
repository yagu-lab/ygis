/** 元のファイルが見つからないレイヤ。設定（saved＝.ygis の記録）を預かっておき、ファイルが見つかったら元のレイヤに戻す */
import { LayerNode } from './layer-node.js';

export class MissingLayer extends LayerNode {
  type = 'missing';
  extent = null;

  constructor(saved, reason) {
    super();
    Object.assign(this, { saved, reason, uid: saved.uid ?? this.uid, name: saved.name, visible: saved.visible, opacity: saved.opacity });
  }

  get fileName() { return this.saved.source.files[0].name; }
}
