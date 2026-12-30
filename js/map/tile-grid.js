/**
 * XYZ タイル（Webメルカトル）と、地図の座標（平面直角座標）の対応。
 *  地図は平面直角座標のまま動かさず、タイルの方を変形して合わせる。
 *  描画用の座標は origin を原点に、東＝+x・南＝+z（camera-rig.js と同じ）。
 */
import { fromLonLat, toLonLat } from '../core/crs.js';

const EARTH = 40075016.686;      // 赤道の長さ m
const MESH = 8;                  // 平らに敷くとき、タイル1枚を 8×8 に分けて曲がりに合わせる
const MAX_TILES = 400;           // 1つのレイヤで一度に使うタイルの上限
const RAD = Math.PI / 180;
const HALF = [0, 0.5, 1];

/** 網目の番号（すべてのタイルで共通） */
export const meshIndex = [];
for (let j = 0; j < MESH; j++) {
  for (let i = 0; i < MESH; i++) {
    const k = j * (MESH + 1) + i;
    meshIndex.push(k, k + MESH + 1, k + 1, k + 1, k + MESH + 1, k + MESH + 2);
  }
}

export class TileGrid {
  #tiles = new Map();

  constructor(epsg, origin) {
    this.epsg = epsg;
    this.origin = origin;
  }

  /** ズーム z の、タイル座標（小数でもよい）→ 描画用の [x, z] */
  #place(z, tx, ty) {
    const n = 2 ** z, lon = tx / n * 360 - 180, lat = Math.atan(Math.sinh(Math.PI * (1 - 2 * ty / n))) / RAD;
    const [e, north] = fromLonLat(this.epsg, lon, lat);
    return [e - this.origin.e, this.origin.n - north];
  }

  /** 描画用の x, z → 0〜1 の世界座標（タイル座標 ÷ 2^z） */
  #world(x, z) {
    const [lon, lat] = toLonLat(this.epsg, x + this.origin.e, this.origin.n - z);
    return [(lon + 180) / 360, (1 - Math.asinh(Math.tan(lat * RAD)) / Math.PI) / 2];
  }

  /** タイル1枚の情報 { key, z, x, y, box: [x0, z0, x1, z1], center, size } */
  tile(z, x, y) {
    const key = `${z}/${x}/${y}`;
    if (!this.#tiles.has(key)) {
      if (this.#tiles.size > 6000) this.#tiles.clear();
      const points = HALF.flatMap((v) => HALF.map((u) => this.#place(z, x + u, y + v)));
      const xs = points.map((p) => p[0]), zs = points.map((p) => p[1]);
      const box = [Math.min(...xs), Math.min(...zs), Math.max(...xs), Math.max(...zs)];
      this.#tiles.set(key, { key, z, x, y, points, box, center: points[4], size: Math.max(box[2] - box[0], box[3] - box[1]) });
    }
    return this.#tiles.get(key);
  }

  /** 平らに敷く網目の頂点（x, 0, z の並び）と uv */
  mesh({ z, x, y }) {
    const position = [], uv = [];
    for (let j = 0; j <= MESH; j++) {
      for (let i = 0; i <= MESH; i++) {
        const [px, pz] = this.#place(z, x + i / MESH, y + j / MESH);
        position.push(px, 0, pz);
        uv.push(i / MESH, j / MESH);
      }
    }
    return { position: new Float32Array(position), uv: new Float32Array(uv) };
  }

  /** 地面の位置 → タイルの中の位置（uv）を求める2次式の係数（6組）。タイルの 3×3 点から最小二乗法で決める */
  fit(tile) {
    if (!tile.fit) {
      const rows = tile.points.map(([x, z]) => {
        const a = (x - tile.center[0]) / tile.size, b = (z - tile.center[1]) / tile.size;
        return [1, a, b, a * a, a * b, b * b];
      });
      const solve = (values) => leastSquares(rows, values);
      const u = solve(tile.points.map((_, k) => HALF[k % 3])), v = solve(tile.points.map((_, k) => HALF[Math.floor(k / 3)]));
      tile.fit = Float32Array.from({ length: 12 }, (_, k) => (k % 2 ? v : u)[k >> 1]);
    }
    return tile.fit;
  }

  /** 画面の細かさ（1px の長さ m）に合うズーム。sharp：高精細な画面で細かめにする度合い */
  zoomFor(metersPerPixel, sharp) {
    const [, y] = this.#world(0, 0), shrink = 1 / Math.cosh(Math.PI * (1 - 2 * y));   // 緯度による縮み
    return Math.round(Math.log2(EARTH * shrink * sharp / (256 * metersPerPixel)));
  }

  /** 範囲 box [x0, z0, x1, z1] に掛かる、ズーム z のタイル */
  cover(box, z) {
    const n = 2 ** z, steps = [0, 0.25, 0.5, 0.75, 1];
    const points = steps.flatMap((v) => steps.map((u) => this.#world(box[0] + (box[2] - box[0]) * u, box[1] + (box[3] - box[1]) * v)))
      .filter(([x, y]) => Number.isFinite(x) && Number.isFinite(y));
    if (!points.length) return [];
    const range = (axis) => {
      const values = points.map((p) => p[axis] * n);
      return [Math.max(0, Math.floor(Math.min(...values))), Math.min(n - 1, Math.floor(Math.max(...values)))];
    };
    const [x0, x1] = range(0), [y0, y1] = range(1), tiles = [];
    if ((x1 - x0 + 1) * (y1 - y0 + 1) > MAX_TILES) return [];
    for (let y = y0; y <= y1; y++) {
      for (let x = x0; x <= x1; x++) {
        const tile = this.tile(z, x, y), b = tile.box;
        if (b[0] < box[2] && b[2] > box[0] && b[1] < box[3] && b[3] > box[1]) tiles.push(tile);
      }
    }
    return tiles;
  }

  /**
   * 3D 用：カメラに近い所ほど細かいタイルを選ぶ。
   * isVisible(box)：見えているか、sizeOnScreen(box, size)：画面での大きさ px、limit：これより大きく見えるタイルは4つに分ける
   */
  coverScene(box, { min, max, isVisible, sizeOnScreen, limit }) {
    const span = Math.max(box[2] - box[0], box[3] - box[1]);
    const start = Math.min(max, Math.max(min, this.zoomFor(span / 256, 1)));
    const found = [];
    const visit = (tile) => {
      const b = tile.box;
      if (b[0] > box[2] || b[2] < box[0] || b[1] > box[3] || b[3] < box[1] || !isVisible(b)) return;
      if (tile.z < max && found.length < MAX_TILES && sizeOnScreen(b, tile.size) > limit) {
        for (let k = 0; k < 4; k++) visit(this.tile(tile.z + 1, tile.x * 2 + (k & 1), tile.y * 2 + (k >> 1)));
      } else found.push(tile);
    };
    this.cover(box, start).forEach(visit);
    return found;
  }
}

/** 最小二乗法：rows × 係数 ≒ values となる係数（ガウスの消去法） */
function leastSquares(rows, values) {
  const n = rows[0].length;
  const m = Array.from({ length: n }, (_, i) => [
    ...Array.from({ length: n }, (__, j) => rows.reduce((sum, r) => sum + r[i] * r[j], 0)),
    rows.reduce((sum, r, k) => sum + r[i] * values[k], 0),
  ]);
  for (let i = 0; i < n; i++) {
    const pivot = m.slice(i).reduce((best, row, k) => (Math.abs(row[i]) > Math.abs(m[best][i]) ? i + k : best), i);
    [m[i], m[pivot]] = [m[pivot], m[i]];
    for (let j = 0; j < n; j++) {
      if (j === i) continue;
      const f = m[j][i] / m[i][i];
      for (let k = i; k <= n; k++) m[j][k] -= f * m[i][k];
    }
  }
  return m.map((row, i) => row[n] / row[i]);
}
