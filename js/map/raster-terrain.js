/**
 * 高さのラスタ1枚の描画の土台：カメラに近い区画は元の細かさ（0.5m なら 0.5m）、遠い区画は粗い網目で描く。
 *  区画の大きさは NODE_CELLS × 2^段階 セル。どの区画も同じ網目を使い回すので、広いデータでも軽い。
 *  地面になる DEM（dem-terrain.js）と、その上に載せるもの（canopy-terrain.js）が、これを広げて使う。
 *  描くものは2つに分かれている：group（色を塗る面）と depth（奥行きだけの面。3D で、山や木の裏側に隠れる所が透けて重なるのを防ぐ）。
 *  skins：この面に背景図を貼るときに使う { uniforms, defines } の一覧（image-painter.js）。
 *  depthUnder：奥行きの面のうち、手前に塗るほかの面と重なる所を抜いたもの。DEM と DSM のように、ほとんど同じ高さの面どうしが、まだらに見え隠れするのを防ぐ。
 */
import * as THREE from '../../lib/three.min.js';
import { shareOf } from '../core/surface.js';
import { NODE_CELLS } from '../io/dem-format.js';
import { classTables, MOST_CLASSES, RAMP_STEPS, rampPixels } from './color-ramps.js';
import { FILL_FRAGMENT, SCREEN_VERTEX, TERRAIN_VERTEX } from './shaders.js';

/** ステンシル（画面の点ごとの印）の使い分け。WALL_BIT：縁の壁を描いた所（面の塗りが、壁に付かないようにする）、COUNT_BITS：数を数えるのに使う部分 */
export const WALL_BIT = 0x80, COUNT_BITS = WALL_BIT - 1;
/** 面や線が重なっても濃くならないよう、画面の同じ点に一度だけ塗る設定。塗り終えたら、画面全体の面（SCREEN_SHAPE）を ERASE の設定で描いて、印を消す */
export const ONCE = { stencilWrite: true, stencilFunc: THREE.EqualStencilFunc, stencilFuncMask: COUNT_BITS, stencilWriteMask: COUNT_BITS, stencilZPass: THREE.IncrementStencilOp };
export const ERASE = {
  depthFunc: THREE.AlwaysDepth, depthWrite: false, stencilWrite: true, stencilFuncMask: COUNT_BITS, stencilWriteMask: COUNT_BITS,
  stencilFail: THREE.ZeroStencilOp, stencilZFail: THREE.ZeroStencilOp, stencilZPass: THREE.ZeroStencilOp,
};
export const SCREEN_SHAPE = new THREE.PlaneGeometry(2, 2);

const MODES = { relief: 0, color: 1, shade: 2 };
const MESH_PX = 3;            // 網目の1辺が、画面でおよそこの px になるまで細かくする
const MIN_RATIO = 3.2;        // 区画の大きさに対する、切替距離の最小の比（継ぎ目が合うために必要）
const MAX_NODES = 4096;
const RAD = Math.PI / 180;

/** 値の表（1セル1バイト）を、グラフィック機能に渡す形にする。smooth：セルの間をなめらかにつなぐか */
export function byteTexture(data, w, h, smooth = false) {
  const texture = new THREE.DataTexture(data, w, h, THREE.RedFormat);
  texture.unpackAlignment = 1;
  if (smooth) texture.minFilter = texture.magFilter = THREE.LinearFilter;
  texture.needsUpdate = true;
  return texture;
}
/** 色の表（RAMP_STEPS × rows 行）を、グラフィック機能に渡す形にする */
export function colorTexture(pixels, rows = 1) {
  const texture = new THREE.DataTexture(pixels, RAMP_STEPS, rows);
  texture.minFilter = texture.magFilter = THREE.LinearFilter;
  texture.needsUpdate = true;
  return texture;
}
/** 表がないときに代わりに渡すもの（どこも 0） */
export const BLANK = byteTexture(new Uint8Array(1), 1, 1);

const textures = new Map();   // 高さの表 → { texture, users }。複製したレイヤどうしで、グラフィック機能のメモリも共有する

/** smooth：グラフィック機能による補間が使えるか（使えない機種では、補間を指定すると表が読めなくなる） */
function borrowTexture(levels, smooth) {
  if (!textures.has(levels)) {
    const [{ w, h }] = levels, texture = new THREE.DataTexture(null, w, h, THREE.RedFormat, THREE.FloatType);
    texture.mipmaps = levels.map((l) => ({ data: l.data, width: l.w, height: l.h }));
    texture.minFilter = smooth ? THREE.LinearMipmapLinearFilter : THREE.NearestMipmapNearestFilter;
    texture.magFilter = smooth ? THREE.LinearFilter : THREE.NearestFilter;
    texture.needsUpdate = true;
    textures.set(levels, { texture, users: 0 });
  }
  const entry = textures.get(levels);
  entry.users++;
  return entry.texture;
}

function returnTexture(levels) {
  const entry = textures.get(levels);
  if (--entry.users) return;
  entry.texture.dispose();
  textures.delete(levels);
}

/** どの区画でも使い回す網目（NODE_CELLS × NODE_CELLS の升目） */
function gridGeometry() {
  const side = NODE_CELLS + 1;
  const position = new Float32Array(side * side * 3);
  const index = [];
  for (let j = 0; j < side; j++) {
    for (let i = 0; i < side; i++) {
      const k = j * side + i;
      position.set([i, j, 0], k * 3);
      if (i < NODE_CELLS && j < NODE_CELLS) index.push(k, k + side, k + 1, k + 1, k + side, k + side + 1);
    }
  }
  const geometry = new THREE.InstancedBufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(position, 3));
  geometry.setIndex(index);
  return geometry;
}

/** 描く区画（左上のセル x, y と段階）の並びを、形に加える */
export function addNodes(geometry, limit) {
  const nodes = new THREE.InstancedBufferAttribute(new Float32Array(limit * 3), 3).setUsage(THREE.DynamicDrawUsage);
  geometry.setAttribute('aNode', nodes);
  return nodes;
}

/** 並びの先頭から count 個だけを GPU に送り、描く */
export function showNodes(geometry, nodes, count) {
  geometry.instanceCount = count;
  nodes.clearUpdateRanges();
  nodes.addUpdateRange(0, count * 3);
  nodes.needsUpdate = true;
}

export class RasterTerrain {
  group = new THREE.Group();
  depth = new THREE.Group();
  skins = [];
  count = 0;                    // いま描く区画の数
  boxes = [];                   // いま描く区画の範囲（x0, z0, x1, z1 の並び）
  offset = 0;                   // 重なる面どうしの前後（小さいほど手前）
  #box = new THREE.Box3();
  #cuts = new Map();            // 手前に塗る面（RasterTerrain）→ そこを抜いた、奥行きの面
  #hidden = new WeakMap();      // 下のレイヤ（RasterTerrain）→ この面が、すっかり覆っているか

  constructor(layer, origin, smooth) {
    Object.assign(this, { layer, origin, smooth });
    const { levels, w, h, rx, ry } = layer.drawn;
    this.levels = levels;
    this.elevation = borrowTexture(levels, smooth);
    this.ramp = colorTexture(rampPixels(layer.style));
    this.uniforms = {
      uElev: { value: this.elevation },
      uSize: { value: new THREE.Vector2(w, h) },
      uTop: { value: levels.length - 1 },
      uOrigin: { value: new THREE.Vector2(layer.x0 - origin.e, origin.n - layer.y0) },
      uCell: { value: new THREE.Vector2(rx, ry) },
      uCover: { value: BLANK },
      uCoverStep: { value: 1 },
      uBase: { value: origin.z },
      uExaggeration: { value: 0 },
      uEye: { value: new THREE.Vector3() },
      uRange: { value: 1 },
      uRamp: { value: this.ramp },
      uStretch: { value: new THREE.Vector2() },
      uClasses: { value: 0 },
      uLimits: { value: new Float32Array(MOST_CLASSES - 1) },
      uColors: { value: new Float32Array(MOST_CLASSES * 3) },
      uMode: { value: 0 },
      uLight: { value: new THREE.Vector3() },
      uStrength: { value: 1 },
      uOpacity: { value: 1 },
      uLeast: { value: 0 },
      uGroundLevel: { value: origin.z },
    };
    this.geometry = gridGeometry();
    this.nodes = addNodes(this.geometry, MAX_NODES);
  }

  /** 描くのに使う表を、同じ大きさの別の表に替える */
  useLevels(levels) {
    const { levels: before } = this;
    if (levels === before) return;
    this.levels = levels;
    this.elevation = this.uniforms.uElev.value = borrowTexture(levels, this.smooth);
    returnTexture(before);
  }

  /** 面を1枚作って、parent（group か depth）に加える */
  mesh(parent, options, geometry = this.geometry) {
    const mesh = new THREE.Mesh(geometry, new THREE.ShaderMaterial({
      glslVersion: THREE.GLSL3, vertexShader: TERRAIN_VERTEX, uniforms: this.uniforms, side: THREE.DoubleSide, transparent: true, polygonOffset: true, ...options,
    }));
    mesh.frustumCulled = false;   // 見えるかどうかは区画ごとに調べる
    parent.add(mesh);
    return mesh;
  }

  /**
   * このレイヤの色を、地面 ground（DemTerrain）に貼る面を作る（group に加える）。すき間やちらつきが出ないよう、地面と同じ網目を使う。
   * stands：地面に貼るのではなく、地面の上に木の高さだけ立てる面にするか（自分の網目を使う）。ground が null なら、地面のない所に平らに敷く
   */
  layOn(ground, { fragmentShader, stands = false, defines = {} }) {
    const onto = !!ground && !stands, from = ground?.uniforms;
    const skin = {
      defines: { CANOPY: '', ...(onto && { ONTO: '' }), ...defines },
      uniforms: {
        ...this.uniforms, uStand: { value: stands }, uOnGround: { value: !!ground }, uGround: { value: ground?.elevation ?? this.elevation },
        uGroundSize: from?.uSize ?? { value: new THREE.Vector2(1, 1) }, uGroundTop: from?.uTop ?? { value: 0 },
        uGroundOrigin: from?.uOrigin ?? { value: new THREE.Vector2() }, uGroundCell: from?.uCell ?? { value: new THREE.Vector2(1, 1) },
        uGroundRange: from?.uRange ?? { value: 1 }, uCover: from?.uCover ?? { value: BLANK }, uCoverStep: from?.uCoverStep ?? { value: 1 },
      },
    };
    return { ground, skin, mesh: this.mesh(this.group, { ...ONCE, ...skin, fragmentShader, depthWrite: false }, onto ? ground.geometry : this.geometry) };
  }

  /** 色を塗る面と、奥行きの面を、すべて捨てる */
  clearMeshes() {
    for (const parent of [this.group, this.depth]) for (const mesh of [...parent.children]) { parent.remove(mesh); mesh.material.dispose(); }
    [...this.#cuts.keys()].forEach((upper) => this.forget(upper));
  }

  /** 奥行きの面のうち、upper（手前に塗る RasterTerrain）に値のある所を抜いたもの */
  depthUnder(upper) {
    if (!this.overlaps(upper)) return this.depth;
    if (!this.#cuts.has(upper)) this.#cuts.set(upper, this.#cut(upper));
    const cut = this.#cuts.get(upper);
    cut.children.forEach((mesh, i) => {
      const { visible, material: { polygonOffsetFactor } } = this.depth.children[i];
      mesh.visible = visible;
      mesh.material.polygonOffsetFactor = mesh.material.polygonOffsetUnits = polygonOffsetFactor;
    });
    return cut;
  }

  #cut({ uniforms: { uElev, uSize, uOrigin, uCell } }) {
    const cut = new THREE.Group(), above = { uAbove: uElev, uAboveSize: uSize, uAboveOrigin: uOrigin, uAboveCell: uCell };
    for (const { geometry, material: { fragmentShader, defines, uniforms } } of this.depth.children) {
      this.mesh(cut, { fragmentShader, colorWrite: false, defines: { ...defines, CUT: '' }, uniforms: { ...uniforms, ...above } }, geometry);
    }
    return cut;
  }

  /** upper がなくなるとき、そこを抜いた面を捨てる */
  forget(upper) {
    this.#cuts.get(upper)?.children.forEach(({ material }) => material.dispose());
    this.#cuts.delete(upper);
  }

  /** ONCE の印を消す面を加える（色を塗る面を、すべて加えたあとに呼ぶ） */
  addEraser() {
    this.mesh(this.group, { ...ERASE, vertexShader: SCREEN_VERTEX, fragmentShader: FILL_FRAGMENT, uniforms: {}, colorWrite: false }, SCREEN_SHAPE);
    this.group.children.forEach((mesh, i) => { mesh.renderOrder = i; });
  }

  /** レイヤの見た目の設定を反映する */
  applyStyle() {
    const { style, opacity, shown } = this.layer, { classed, classes } = style, u = this.uniforms;
    this.group.visible = shown && opacity > 0;
    u.uOpacity.value = opacity;
    u.uMode.value = MODES[style.mode];
    u.uStretch.value.set(style.min, style.max);
    u.uClasses.value = classed ? classes.colors.length : 0;
    if (this.classes !== classes) {
      this.classes = classes;
      const { limits, colors } = classTables(classes);
      u.uLimits.value = limits;
      u.uColors.value = colors;
    }
    u.uStrength.value = style.strength;
    const az = style.azimuth * RAD, alt = style.altitude * RAD;
    u.uLight.value.set(Math.cos(alt) * Math.sin(az), Math.cos(alt) * Math.cos(az), Math.sin(alt));
    const key = JSON.stringify([style.ramp, style.reversed, style.stops]);
    if (this.rampKey !== key) {
      this.rampKey = key;
      this.ramp.image.data = rampPixels(style);
      this.ramp.needsUpdate = true;
    }
  }

  /** 重なる面どうしの前後を決める */
  setOffset(offset) {
    this.offset = offset;
    for (const { material } of this.group.children) material.polygonOffsetFactor = material.polygonOffsetUnits = offset;
    for (const { material } of this.depth.children) material.polygonOffsetFactor = material.polygonOffsetUnits = offset + 1;
  }

  /**
   * いまの視点で描く区画を選ぶ。
   * view = { flat（2D か）, eye（カメラの位置）, clearance（地面からの高さ）, frustum（見える範囲）, exaggeration, floor（一番低い面の高さ）, pixelsPerRadian }
   */
  selectNodes(view) {
    const { layer: { drawn }, uniforms: u } = this;
    this.view = view;
    this.count = 0;
    this.range = Math.max(MIN_RATIO, view.pixelsPerRadian / (NODE_CELLS * MESH_PX)) * NODE_CELLS * Math.max(drawn.rx, drawn.ry);
    u.uRange.value = this.range;
    u.uExaggeration.value = view.exaggeration;
    u.uEye.value.set(view.eye.x, view.clearance, view.eye.z);
    this.#select(drawn.nodes.length - 1, 0, 0);
    showNodes(this.geometry, this.nodes, this.count);
    for (const { material } of this.group.children) material.depthTest = !view.flat;   // 2D は重なりの順番どおりに塗るだけ
  }

  #select(level, p, q) {
    const { layer: { drawn }, view } = this, { nx, ny, range } = drawn.nodes[level];
    if (p >= nx || q >= ny) return;
    const k = (q * nx + p) * 2, low = range[k], high = range[k + 1];
    if (low > high) return;   // 値のない区画
    const cells = NODE_CELLS << level, o = this.uniforms.uOrigin.value;
    const x0 = o.x + (p * cells - 0.5) * drawn.rx, x1 = x0 + cells * drawn.rx;
    const z0 = o.y + (q * cells - 0.5) * drawn.ry, z1 = z0 + cells * drawn.ry;
    const onEdge = !p || !q || (p + 1) * cells >= drawn.w || (q + 1) * cells >= drawn.h;
    const [bottom, top] = this.levelsOf(low, high, [x0, z0, x1, z1], onEdge);
    this.#box.min.set(x0, bottom, z0);
    this.#box.max.set(x1, top, z1);
    if (!view.frustum.intersectsBox(this.#box)) return;
    const dx = Math.max(x0 - view.eye.x, 0, view.eye.x - x1), dz = Math.max(z0 - view.eye.z, 0, view.eye.z - z1);
    if (level > 0 && Math.hypot(dx, dz, view.clearance) < this.range * 2 ** level) {
      for (let i = 0; i < 4; i++) this.#select(level - 1, p * 2 + (i & 1), q * 2 + (i >> 1));
    } else if (this.count < MAX_NODES) {
      const node = [p * cells, q * cells, level];
      this.nodes.array.set(node, this.count * 3);
      [x0, z0, x1, z1].forEach((v, i) => { this.boxes[this.count * 4 + i] = v; });
      this.count++;
      if (onEdge) this.addEdge(node);
    }
  }

  /** 区画の中の値の範囲 → 描く高さの範囲 [下, 上]（描画用の座標）。広げた部品が決める */
  levelsOf(low, high) {
    const { origin, view } = this;
    return [(low - origin.z) * view.exaggeration, (high - origin.z) * view.exaggeration];
  }

  /** ほかのラスタの描画の部品と、範囲が重なっているか（隣り合うデータの端の、わずかな重なりは除く） */
  overlaps({ layer }) {
    const a = this.layer.extent, b = layer.extent, least = Math.max(this.layer.rx, this.layer.ry, layer.rx, layer.ry) / 2;
    return Math.min(a[2], b[2]) - Math.max(a[0], b[0]) > least && Math.min(a[3], b[3]) - Math.max(a[1], b[1]) > least;
  }

  /** lower（下のレイヤの RasterTerrain）を、すっかり覆っているか */
  hides(lower) {
    if (!this.overlaps(lower)) return false;
    if (!this.#hidden.has(lower)) this.#hidden.set(lower, shareOf(this.layer, lower.layer) === 1);
    return this.#hidden.get(lower);
  }

  /** 縁に掛かる区画を選んだとき（地面だけが、壁を作るのに使う） */
  addEdge() {}

  dispose() {
    this.clearMeshes();
    returnTexture(this.levels);
    this.ramp.dispose();
    this.geometry.dispose();
  }
}
