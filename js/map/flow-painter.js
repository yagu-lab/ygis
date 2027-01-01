/**
 * 「水の流れ」レイヤの描画：たくさんの粒が、流れの表（js/analysis/watershed.js の field）の向きに流れ下り、短い尾を引く。
 *  粒は、見えている範囲の、標高のある所に、雨のように現れ、しばらく流れて消える。急な所ほど速く、水の集まる所ほど太い。
 *  速さは画面の上の長さで決めるので、どの縮尺でも同じように見える。3D では、尾も地面の高さに載せる。
 */
import * as THREE from '../../lib/three.min.js';
import { LEVEL_STEP } from '../analysis/watershed.js';
import { clamp } from '../core/format.js';
import { FLOW_LIMITS } from '../layers/flow-layer.js';
import { unitRgb } from './color-ramps.js';
import { LINE_FRAGMENT, LINE_VERTEX } from './shaders.js';
import { LIFT_PX } from './vector-painter.js';
import { instanced } from './vector-pieces.js';

const MOST = FLOW_LIMITS.grains[1];
const TAIL = 12;                         // 尾の点の数（頭も数える）
const BEAT = 0.045;                      // 尾の点を打つ間隔 秒
const PACE = 55;                         // ふつうの速さ px/秒
const SLOWEST = 0.45, FASTEST = 1.5;     // 傾きによる速さの割合の範囲
const LIFE = [2.5, 6];                   // 粒が現れてから消えるまで 秒
const FADE = 0.5;                        // 現れるとき・消えるときに、薄くしておく 秒
const LONGEST = 0.1;                     // 1回に進める時間の上限 秒（止まっていたあと、一気に飛ばないように）
const STEPS = 48;                        // 1回に、表のセルをたどる数の上限
const TRIES = 6;                         // 粒の現れる所を探す回数（標高のない所に当たったら、やり直す）
const DENSITY = 1 / 90;                  // 画面の広さに対する、粒の数の上限（粒/px²）
const TURN = 0.5;                        // 向きを変える早さ（小さいほど、なめらかに曲がる）
const WIDTH = [1.3, 3.4];                // 線の太さ px（細い流れ〜水の集まった流れ）
const AREAS = [8, 17];                   // 太さを変える集水面積の範囲（2 の何乗 m² か。256 m² 〜 13 ha）
const SURROUND = 1.7;                    // 3D で、見ている中心のまわりに粒を出す広さ（2D で見える範囲の何倍か）

/** 向きの表の値（0〜255。東から時計回り）→ 東へ・南へ進む割合 */
const EAST = Float32Array.from({ length: 256 }, (_, k) => Math.cos(k * Math.PI / 128)), SOUTH = Float32Array.from({ length: 256 }, (_, k) => Math.sin(k * Math.PI / 128));

export class FlowPainter {
  group = new THREE.Group();
  #field = null;                         // いま流している表
  #time = 0;                             // 前に描いた時刻 秒
  #beat = 0;                             // 前に尾の点を打ってからの時間 秒
  // 粒ごとの値。tails：尾の点（x, 標高, z を TAIL 個。後ろほど新しく、最後が頭）
  #tails = new Float32Array(MOST * TAIL * 3);
  #course = new Float32Array(MOST * 2);                  // 進んでいる向き（東へ, 南へ）
  #ages = new Float32Array(MOST).fill(Infinity);         // 現れてからの時間（寿命より大きければ、もういない）
  #lives = new Float32Array(MOST);
  #paces = new Float32Array(MOST);                       // 傾きで決まる速さの割合
  #sizes = new Float32Array(MOST);                       // 太さ px

  /** context = { origin（描画用の座標の原点）, project } */
  constructor(layer, { origin, project }) {
    Object.assign(this, { layer, origin, project });
    this.uniforms = {
      uViewport: { value: new THREE.Vector2(1, 1) }, uBase: { value: origin.z }, uExaggeration: { value: 0 }, uNear: { value: 1 }, uLift: { value: 0 }, uOpacity: { value: 1 }, uColor: { value: new THREE.Vector3() }, uWidth: { value: 1 },
    };
    this.material = new THREE.ShaderMaterial({ glslVersion: THREE.GLSL3, vertexShader: LINE_VERTEX, fragmentShader: LINE_FRAGMENT, uniforms: this.uniforms, defines: { FLOW: true }, transparent: true, depthWrite: false, side: THREE.DoubleSide });
    const pieces = MOST * (TAIL - 1);
    this.shape = instanced({ aFrom: new Float32Array(pieces * 3), aTo: new Float32Array(pieces * 3), aLook: new Float32Array(pieces * 2) }, { aLook: 2 });
    Object.values(this.shape.attributes).forEach((attribute) => { if (attribute.isInstancedBufferAttribute) attribute.setUsage(THREE.DynamicDrawUsage); });
    const mesh = new THREE.Mesh(this.shape, this.material);
    mesh.frustumCulled = false;
    this.group.add(mesh);
    this.applyStyle();
  }

  /** 動き続けているか（見えている間は、視点が止まっていても描き直す） */
  get isLively() { return this.group.visible; }

  applyStyle() {
    const { layer: { style, opacity, shown, field }, uniforms: u } = this;
    this.group.visible = shown && opacity > 0 && !!field;
    u.uOpacity.value = opacity;
    u.uColor.value.fromArray(unitRgb(style.color));
  }

  update(view) {
    const { layer: { style, field }, uniforms: u } = this, ratio = view.pixelRatio, now = performance.now() / 1000, passed = Math.min(LONGEST, now - this.#time);
    this.#time = now;
    u.uViewport.value.set(view.width * ratio, view.height * ratio);
    u.uExaggeration.value = view.exaggeration;
    u.uNear.value = view.near;
    u.uLift.value = view.flat ? 0 : LIFT_PX / view.pixelsPerRadian;
    u.uWidth.value = ratio;
    this.material.depthTest = !view.flat;
    if (field !== this.#field) {
      this.#field = field;
      this.#ages.fill(Infinity);
    }
    this.#flow(view, passed, style);
    this.#draw(Math.min(style.grains, MOST));
  }

  /** 粒を、時間 dt 秒だけ進める */
  #flow(view, dt, { grains, speed }) {
    const box = this.#boxOf(view), { width, height } = view, count = box ? Math.min(grains, MOST, Math.ceil(width * height * DENSITY)) : 0, tails = this.#tails, last = (TAIL - 1) * 3;
    this.#beat += dt;
    const marks = this.#beat >= BEAT;
    if (marks) this.#beat %= BEAT;
    for (let n = 0; n < MOST; n++) {
      if (n >= count) { this.#ages[n] = Infinity; continue; }
      const at = n * TAIL * 3, x = tails[at + last], z = tails[at + last + 2];
      this.#ages[n] += dt;
      if (!(this.#ages[n] < this.#lives[n]) || x < box[0] || z < box[1] || x > box[2] || z > box[3]) { this.#rain(n, box); continue; }
      if (marks) {
        this.#paces[n] = this.#paceOf(at);
        tails.copyWithin(at, at + 3, at + last + 3);
      }
      this.#move(n, at + last, PACE * speed * this.#paces[n] * dt * view.metersPerPixel);
    }
  }

  /** 粒を出す範囲（見えている所と、表の範囲の重なり。描画用の座標 [x0, z0, x1, z1]。なければ null） */
  #boxOf({ box: [x0, z0, x1, z1], flat }) {
    const { x0: west, y0: north, w, h, rx, ry } = this.#field, { origin } = this, grow = flat ? 1 : SURROUND, x = (x0 + x1) / 2, z = (z0 + z1) / 2, wide = (x1 - x0) / 2 * grow, tall = (z1 - z0) / 2 * grow;
    const left = west - origin.e, top = origin.n - north, reach = flat ? [wide, tall] : [Math.max(wide, tall), Math.max(wide, tall)];
    const seen = [Math.max(left, x - reach[0]), Math.max(top, z - reach[1]), Math.min(left + w * rx, x + reach[0]), Math.min(top + h * ry, z + reach[1])];
    return seen[0] < seen[2] && seen[1] < seen[3] ? seen : null;
  }

  /** 描画用の座標の点の、表の中の番号（範囲の外と、標高のない所は -1） */
  #cellAt(x, z) {
    const { origin } = this, { x0, y0, rx, ry, w, h, level } = this.#field, i = Math.floor((x + origin.e - x0) / rx), j = Math.floor((y0 - origin.n + z) / ry), k = j * w + i;
    return i < 0 || j < 0 || i >= w || j >= h || !level[k] ? -1 : k;
  }

  /** 地面の高さ（地面のない所では otherwise） */
  #heightAt(x, z, otherwise) { return this.project.footing.heightAt(x + this.origin.e, this.origin.n - z) ?? otherwise; }

  /** n 番目の粒を、新しい所に出す */
  #rain(n, [x0, z0, x1, z1]) {
    this.#ages[n] = Infinity;
    for (let i = 0; i < TRIES; i++) {
      const x = x0 + Math.random() * (x1 - x0), z = z0 + Math.random() * (z1 - z0), k = this.#cellAt(x, z);
      if (k < 0) continue;
      const place = [x, this.#heightAt(x, z, this.origin.z), z], angle = this.#field.angle[k];
      for (let p = 0, at = n * TAIL * 3; p < TAIL; p++, at += 3) this.#tails.set(place, at);
      this.#course.set([EAST[angle], SOUTH[angle]], n * 2);
      this.#ages[n] = 0;
      this.#lives[n] = LIFE[0] + Math.random() * (LIFE[1] - LIFE[0]);
      this.#paces[n] = SLOWEST;
      this.#sizes[n] = this.#sizeOf(k);
      return;
    }
  }

  /** 集水面積に見合った太さ px */
  #sizeOf(k) {
    const { level, rx, ry } = this.#field, power = (level[k] - 1) / LEVEL_STEP + Math.log2(rx * ry), t = clamp((power - AREAS[0]) / (AREAS[1] - AREAS[0]), 0, 1);
    return WIDTH[0] + (WIDTH[1] - WIDTH[0]) * t;
  }

  /** n 番目の粒の頭（tails の head 番目）を、表の向きに length m だけ進める。1度に進むのは1セルまで */
  #move(n, head, length) {
    const { angle, rx, ry } = this.#field, tails = this.#tails, course = this.#course, cell = Math.min(rx, ry), steps = clamp(Math.ceil(length / cell), 1, STEPS), step = Math.min(length / steps, cell);
    let x = tails[head], z = tails[head + 2], east = course[n * 2], south = course[n * 2 + 1], k = -1;
    for (let i = 0; i < steps; i++) {
      k = this.#cellAt(x, z);
      if (k < 0) { this.#ages[n] = Math.max(this.#ages[n], this.#lives[n] - FADE); break; }          // DEM の外へ流れ出たら、消えていく
      const a = angle[k];
      east += (EAST[a] - east) * TURN;
      south += (SOUTH[a] - south) * TURN;
      const size = Math.hypot(east, south);
      if (size > 0.2) { east /= size; south /= size; } else { east = EAST[a]; south = SOUTH[a]; }        // ほとんど逆を向いたとき
      x += east * step;
      z += south * step;
    }
    course[n * 2] = east;
    course[n * 2 + 1] = south;
    if (k >= 0) this.#sizes[n] += (this.#sizeOf(k) - this.#sizes[n]) * 0.1;
    tails[head] = x;
    tails[head + 1] = this.#heightAt(x, z, tails[head + 1]);          // DEM の外へ出たら、その前の高さのまま（下へ落ちる線に見えないように）
    tails[head + 2] = z;
  }

  /** 尾の始まりから頭までの傾きに見合った、速さの割合（急なほど速い）。at：尾の始まり */
  #paceOf(at) {
    const tails = this.#tails, head = at + (TAIL - 1) * 3, length = Math.hypot(tails[head] - tails[at], tails[head + 2] - tails[at + 2]);
    return length ? clamp(SLOWEST + 0.9 * Math.sqrt(Math.max(0, tails[at + 1] - tails[head + 1]) / length), SLOWEST, FASTEST) : SLOWEST;
  }

  /** 粒の尾を、線の並びにして渡す */
  #draw(count) {
    const { aFrom, aTo, aLook } = this.shape.attributes, tails = this.#tails, phase = this.#beat / BEAT;
    let m = 0;
    for (let n = 0; n < count; n++) {
      const age = this.#ages[n], left = this.#lives[n] - age;
      if (!(left > 0)) continue;
      const strength = Math.min(1, age / FADE, left / FADE);
      for (let p = 0, at = n * TAIL * 3; p < TAIL - 1; p++, at += 3, m++) {
        for (let c = 0; c < 3; c++) { aFrom.array[m * 3 + c] = tails[at + c]; aTo.array[m * 3 + c] = tails[at + 3 + c]; }
        aLook.array[m * 2] = strength * clamp((p + 1 - phase) / (TAIL - 1), 0, 1);
        aLook.array[m * 2 + 1] = this.#sizes[n];
      }
    }
    this.shape.instanceCount = m;
    for (const [attribute, size] of [[aFrom, 3], [aTo, 3], [aLook, 2]]) {
      attribute.clearUpdateRanges();
      attribute.addUpdateRange(0, m * size);
      attribute.needsUpdate = true;
    }
  }

  dispose() {
    this.shape.dispose();
    this.material.dispose();
  }
}
