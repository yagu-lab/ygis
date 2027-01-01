/** レイヤパネルの木を作る部品：レイヤとグループに共通の部分と、グループ */
export class LayerNode {
  uid = Math.random().toString(36).slice(2, 12);      // 印刷レイアウトの凡例などから、このレイヤを指すための名札（.ygis にも残す）
  parent = null;                  // 入っているグループ
  visible = true;                 // 自分のチェック
  expanded = false;               // レイヤパネルで開いているか（グループは中のレイヤ、ラスタは凡例）
  opacity = 1;
  credit = '';                    // 出典の表示
  isRaster = false;               // 地図の座標系に合わせて変換できない、升目のデータか（高さのラスタ・写真）

  /** 地図に表示するか（入っているグループのチェックも、すべて付いているか） */
  get shown() { return this.visible && (this.parent?.shown ?? true); }
}

/** グループ。children は、上に表示するものほど前（レイヤパネルの並びと同じ） */
export class Group extends LayerNode {
  type = 'group';
  expanded = true;
  children = [];

  constructor(name, children = []) {
    super();
    this.name = name;
    this.put(children, 0);
  }

  /** nodes を、並びの index 番目に入れる */
  put(nodes, index) {
    this.children.splice(index, 0, ...nodes);
    nodes.forEach((node) => { node.parent = this; });
  }

  /** node を抜く → 抜いた位置 */
  take(node) {
    const index = this.children.indexOf(node);
    this.children.splice(index, 1);
    node.parent = null;
    return index;
  }

  /** 中のレイヤ（下の階層も含む） */
  get layers() { return this.children.flatMap((node) => (node.type === 'group' ? node.layers : [node])); }

  /** node が、このグループ自身か、その中にあるか */
  holds(node) {
    for (let at = node; at; at = at.parent) if (at === this) return true;
    return false;
  }
}

/** 地図に描くレイヤか（グループと、ファイルの見つからないレイヤ、表は違う） */
export const isDrawn = (node) => !!node && !['group', 'missing', 'table'].includes(node.type);
/** 地物か行を持つレイヤか（点・線・面と、表） */
export const hasRows = (node) => ['vector', 'table'].includes(node?.type);
