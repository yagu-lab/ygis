/**
 * 視点：地面の1点（target）を、距離・傾き・方位で見る。
 *  2D は「真上から、高さをつぶした地形を見る」視点。高さが 0 の平面を真上から見るので、位置も縮尺も正確な平面図になる。
 *  座標：target は実際の座標（東 e・北 n・標高 z）。描画用の座標は origin を原点に、東＝+X・上＝+Y・北＝−Z。
 *  pitch：0＝真上〜約90°＝水平。azimuth：画面の上が向く方角（北＝0、時計回り）。角度はラジアン。
 */
import * as THREE from '../../lib/three.min.js';

const FOV = 38 * Math.PI / 180;
export const MAX_PITCH = 87 * Math.PI / 180;

export class CameraRig {
  origin = { e: 0, n: 0, z: 0 };
  target = { e: 0, n: 0, z: 0 };
  distance = 1000;
  pitch = 0;
  azimuth = 0;
  exaggeration = 0;      // いまの高さの倍率（2D は 0）
  width = 1;
  height = 1;
  camera = new THREE.PerspectiveCamera(FOV * 180 / Math.PI, 1, 1, 1e5);

  #tan = Math.tan(FOV / 2);

  /** 画面中央での 1px の長さ m */
  get metersPerPixel() { return this.distance * 2 * this.#tan / this.height; }
  distanceFor(metersPerPixel) { return metersPerPixel * this.height / (2 * this.#tan); }
  get pixelsPerRadian() { return this.height / (2 * this.#tan); }

  /** 見ている中心のまわり（東西 ±x・南北 ±z・上下 ±y）の箱が、いまの向きのまま画面に収まる距離 */
  distanceToFit(x, z, y) {
    const { forward, right, up } = this.axes(), aspect = this.width / this.height;
    let distance = 0;
    for (let i = 0; i < 8; i++) {
      const corner = new THREE.Vector3(i & 1 ? x : -x, i & 2 ? y : -y, i & 4 ? z : -z);
      const wide = Math.max(Math.abs(corner.dot(right)) / aspect, Math.abs(corner.dot(up))) / this.#tan;
      distance = Math.max(distance, wide - corner.dot(forward));
    }
    return distance;
  }

  /** 標高 → 描画用の高さ */
  levelOf(z) { return (z - this.origin.z) * this.exaggeration; }

  toLocal({ e, n, z }) {
    return new THREE.Vector3(e - this.origin.e, this.levelOf(z), this.origin.n - n);
  }

  /** カメラの前・右・上の向き（描画用の座標） */
  axes() {
    const sp = Math.sin(this.pitch), cp = Math.cos(this.pitch), sa = Math.sin(this.azimuth), ca = Math.cos(this.azimuth);
    return {
      forward: new THREE.Vector3(sp * sa, -cp, -sp * ca),
      right: new THREE.Vector3(ca, 0, sa),
      up: new THREE.Vector3(cp * sa, sp, -cp * ca),
    };
  }

  /** 画面の端まで届く長さにした、右・上の向き（背景と光線の計算用） */
  spread() {
    const { forward, right, up } = this.axes();
    return { forward, right: right.multiplyScalar(this.#tan * this.width / this.height), up: up.multiplyScalar(this.#tan) };
  }

  /** カメラの位置（描画用の座標） */
  eye() {
    return this.toLocal(this.target).addScaledVector(this.axes().forward, -this.distance);
  }

  /** 画面の点（px）を通る光線 { from, dir } */
  ray(px, py) {
    const { forward, right, up } = this.spread();
    const dir = forward.addScaledVector(right, px / this.width * 2 - 1).addScaledVector(up, 1 - py / this.height * 2);
    return { from: this.eye(), dir: dir.normalize() };
  }

  /** 地点 { e, n, z } → 画面の点 { px, py }（カメラの後ろなら null）。apply のあとに使う */
  toScreen(place) {
    const { x, y, z } = this.toLocal(place).project(this.camera);
    return z < 1 ? { px: (x + 1) / 2 * this.width, py: (1 - y) / 2 * this.height } : null;
  }

  /** 光線が、高さ y の水平面と交わる所の { e, n }（空を向いているときは null） */
  onPlane({ from, dir }, y) {
    const t = (y - from.y) / dir.y;
    if (!(t > 0) || !Number.isFinite(t)) return null;
    return { e: this.origin.e + from.x + dir.x * t, n: this.origin.n - from.z - dir.z * t };
  }

  /** 地点 p を画面上で動かさずに、factor 倍に遠ざける（1未満で近づく） */
  zoomAbout(p, factor) {
    const t = this.target;
    this.target = { e: p.e + (t.e - p.e) * factor, n: p.n + (t.n - p.n) * factor, z: p.z + (t.z - p.z) * factor };
    this.distance *= factor;
  }

  /** 描画用のカメラに反映する。near・far は描く奥行きの範囲 m */
  apply(near, far) {
    const { camera } = this;
    const { forward, up } = this.axes();
    camera.position.copy(this.eye());
    camera.up.copy(up);
    camera.lookAt(forward.add(camera.position));
    camera.aspect = this.width / this.height;
    camera.near = near;
    camera.far = far;
    camera.updateProjectionMatrix();
    camera.updateMatrixWorld();
  }
}
