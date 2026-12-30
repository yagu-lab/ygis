/** 縦断面図のもとになる値：線に沿って、ラスタの1セル以下の間隔で、地面の高さと木の高さを調べる */
import { traceLine } from './measure.js';

const WINDOW = 5;                // 勾配を見る区間の長さ m

/** 小さい順の並び list の中で、value 以下の一番後ろの番号（最後の1つは除く） */
function indexOf(list, value) {
  let low = 0, high = list.length - 2;
  while (low < high) {
    const middle = (low + high + 1) >> 1;
    if (list[middle] <= value) low = middle; else high = middle - 1;
  }
  return Math.max(0, low);
}

export class Profile {
  /** line：地図の座標の折れ線、surface：地面（core/surface.js）、treeAt(東, 北)：木の高さ（分からない所は null） */
  constructor(line, surface, treeAt) {
    const { distance, height, horizontal } = traceLine(line, surface);
    this.line = line;
    this.length = horizontal;
    this.distance = distance;                  // 始点からの水平距離
    this.ground = height;                      // 基準の標高（ラスタのない所は NaN）
    this.corners = [0];                        // 折れ点までの水平距離
    for (let i = 1; i < line.length; i++) this.corners.push(this.corners.at(-1) + Math.hypot(line[i][0] - line[i - 1][0], line[i][1] - line[i - 1][1]));
    this.along = [0];                          // 始点からの斜距離
    for (let i = 1; i < distance.length; i++) {
      const rise = height[i] - height[i - 1], step = distance[i] - distance[i - 1];
      this.along.push(this.along[i - 1] + (rise === rise ? Math.hypot(step, rise) : step));
    }
    this.tree = distance.map((d) => Math.max(0, treeAt(...this.placeAt(d)) ?? 0));
    this.hasTree = this.tree.some((z) => z > 0);
    const levels = height.filter(Number.isFinite);
    this.hasGround = levels.length > 1;
    this.low = levels.reduce((a, b) => Math.min(a, b), Infinity);
    this.high = height.reduce((top, z, i) => (Number.isFinite(z) ? Math.max(top, z + this.tree[i]) : top), -Infinity);
  }

  /** 始点からの水平距離 d の地点 [東, 北] */
  placeAt(d) {
    const i = indexOf(this.corners, d), [a, b] = [this.line[i], this.line[i + 1]], span = this.corners[i + 1] - this.corners[i];
    const t = span ? (d - this.corners[i]) / span : 0;
    return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
  }

  /** 距離 d での、調べた値の補間 */
  #read(list, d) {
    const i = indexOf(this.distance, d), span = this.distance[i + 1] - this.distance[i];
    return list[i] + (list[i + 1] - list[i]) * (span ? (d - this.distance[i]) / span : 0);
  }

  /** 距離 d での値 { distance, along（斜距離）, ground, tree, grade（前後あわせて WINDOW m の勾配。線の向きに上りなら正） }。標高がない所は NaN */
  at(d) {
    const from = Math.max(0, d - WINDOW / 2), to = Math.min(this.length, d + WINDOW / 2);
    return {
      distance: d, along: this.#read(this.along, d), ground: this.#read(this.ground, d), tree: this.#read(this.tree, d),
      grade: (this.#read(this.ground, to) - this.#read(this.ground, from)) / (to - from),
    };
  }
}
