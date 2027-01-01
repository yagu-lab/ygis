/**
 * 地図の画面（メインキャンバス）：レイヤの描画、2D ⇄ 3D の切り替え、視点の移動。
 *  レイヤは下から順に1枚ずつ塗り重ねる。種類ごとの描き方は dem-terrain・canopy-terrain・photo-painter・tile-painter・vector-painter・flow-painter にある。
 *  3D の高さは、レイヤの種類で決まる：地面（Project.ground＝DEM）の形が土台で、SLOPE・その他のラスタ・点線面は、地面に貼り付ける。DSM と DCM は、表層（木や建物の上）の形で描く。
 *  写真と背景図は、それより下にある面（地面・DSM・DCM）の表面に貼り付ける。
 *  見え方は、2D でも 3D でも並び順で決まる：同じ場所では、上のレイヤが手前に見える。立てた森（Project.trees＝「森の立体化」を ON にした DCM）だけは例外で、上にあるラスタも、木に隠れる。線や面は、木にも表層にも隠れない。
 *  知らせる出来事：'view'（視点が変わった）、'mode'（2D・3D が切り替わった）、'flattened'（3D で見るものがなくなり、2D に戻した）、'exaggeration'
 */
import * as THREE from '../../lib/three.min.js';
import { zoneExtent } from '../core/crs.js';
import { Emitter } from '../core/emitter.js';
import { clamp } from '../core/format.js';
import { CameraRig, MAX_PITCH } from './camera-rig.js';
import { CanopyTerrain } from './canopy-terrain.js';
import { DemTerrain } from './dem-terrain.js';
import { FlowPainter } from './flow-painter.js';
import { ImagePainter } from './image-painter.js';
import { PhotoPainter } from './photo-painter.js';
import { BACKDROP_FRAGMENT, SCREEN_VERTEX } from './shaders.js';
import { TileGrid } from './tile-grid.js';
import { TilePainter } from './tile-painter.js';
import { TileStore } from './tile-store.js';
import { VectorPainter } from './vector-painter.js';

const TILT = 55 * Math.PI / 180;       // 3D に切り替えたときの傾き
const SWITCH_MS = 1000, FLY_MS = 450;
const SLOW_MS = 24, LAG_LIMIT = 100;    // 動いているものを描くとき、次の番までがこれより長ければ、1回おきに休む
const FIT_MARGIN = 1.08;               // 全体表示の余白
const PX_M = 0.0254 / 96;              // 画面の 1px の長さ m（縮尺の計算用。QGIS と同じ 96dpi）
const MIN_MPP = 0.002;                 // 一番拡大したときの 1px の長さ m
const WIDEST = 3e6;                    // 背景図があるときに、一番縮小したときの画面の高さ m
const SURROUND = 2.5;                  // 3D で、DEM のまわりに背景図を敷く広さ（DEM の対角線の何倍か）
const FLOOR_GAP = 1;                   // 平らに敷く面を、DEM の最低標高より下げる長さ m
const ORIGIN_REACH = 20000;            // まだデータがないとき、描画用の座標の原点からこれ以上離れたら、原点を移す m（遠いと、位置の細かさが足りなくなる）
const MARK_ORDER = ['guide', 'basins', 'streams', 'outlets', 'probe', 'selectionHalo', 'selection', 'foundHalo', 'found', 'targetHalo', 'target', 'profile', 'sketch', 'middles', 'vertices', 'grip', 'snap', 'profileSpot'];      // 一時的な図形を重ねる順（後ろほど上）
export const EXAGGERATIONS = [1, 1.5, 2];      // 選べる高さの強調（倍）

const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)');
const ease = (t) => t * t * (3 - 2 * t);
/** 選べる高さの強調のうち、一番近いもの */
const nearestExaggeration = (value) => EXAGGERATIONS.reduce((best, each) => (Math.abs(each - value) < Math.abs(best - value) ? each : best));

export class MapView extends Emitter {
  mode = '2d';
  exaggeration = 1;                    // 3D の高さの強調（1＝実寸）
  rig = new CameraRig();
  #painters = new Map();               // レイヤ → 描画の部品
  #marks = new Map();                  // 一時的な図形の名前 → 描画の部品
  #anchor = null;                      // 描画用の座標の原点を決めたもの（'dem' 地面、'dsm' DEM の代わりの DSM、'other' ほかのレイヤ、null まだない）
  #frame = 0;
  #tick = 0;                           // 動いているもの（水の流れ）のための、次の描き直しの予約
  #drawn = 0;                          // 最後に描いた時刻 ms（同じ時刻に、2度描かないように）
  #lag = 0;                            // 描いてから、次の番が来るまでの時間 ms（ならした値）
  #rested = false;                     // 前の番を、休んだか
  #flight = null;                      // 視点を動かしている途中なら、時刻に合わせて進める関数
  #goal = {};                          // その行き先
  #wake = null;                        // 画面の地図を休ませている間、描き直しの代わりに呼ぶ関数

  constructor(host, project) {
    super();
    this.host = host;
    this.project = project;
    this.renderer = new THREE.WebGLRenderer({ antialias: true, stencil: true, powerPreference: 'high-performance' });
    this.renderer.autoClear = false;   // 1枚ずつ重ねて描くので、消すのは自分で行う
    this.canvas = this.renderer.domElement;
    host.prepend(this.canvas);
    this.maxTextureSize = this.renderer.capabilities.maxTextureSize;
    this.tiles = new TileStore(() => this.requestRender());

    this.backdrop = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), new THREE.ShaderMaterial({
      glslVersion: THREE.GLSL3, vertexShader: SCREEN_VERTEX, fragmentShader: BACKDROP_FRAGMENT, depthTest: false, depthWrite: false,
      uniforms: { uForward: { value: null }, uRight: { value: null }, uUp: { value: null }, uSky: { value: 0 } },
    }));
    this.backdrop.frustumCulled = false;
    // DEM のない所の地面（奥行きだけ）。面の塗りや、背景図の前後の判定に使う
    this.plain = new THREE.Mesh(new THREE.CircleGeometry(1, 64).rotateX(-Math.PI / 2),
      new THREE.MeshBasicMaterial({ colorWrite: false, polygonOffset: true, polygonOffsetFactor: 2, polygonOffsetUnits: 8 }));

    new ResizeObserver(() => this.#resize()).observe(host);
    window.addEventListener('resize', () => this.#resize());   // 表示倍率の違う画面へ移したとき
    this.canvas.addEventListener('webglcontextrestored', () => this.requestRender());
    project.on('ground', () => this.#syncLayers());
    project.on('crs', () => this.#rebase());
    project.on('layers', () => this.#syncLayers());
    project.on('style', (layer) => {
      this.#painters.get(layer)?.applyStyle();
      this.requestRender();
    });
    project.on('data', (data) => {
      for (const [layer, painter] of this.#painters) if (layer.data === data && layer.type === 'vector') painter.rebuild(true);
      if (!this.#anchor && data.extent) this.#rebase();       // 何もない地図に描いた、最初の地物
      this.requestRender();
    });
    this.#resize();
  }

  get is3d() { return this.mode === '3d'; }
  get moving() { return !!this.#flight; }
  /** 縮尺の分母（1:1000 なら 1000）。3D では画面中央での値 */
  get scale() { return this.rig.metersPerPixel / PX_M; }

  // ---- レイヤ ----

  #syncLayers() {
    const { layers } = this.project;
    for (const [layer, painter] of this.#painters) {
      if (layers.includes(layer) && painter instanceof this.#painterClass(layer) && painter.kind === layer.kind) continue;      // 種類を変えて、描き方の変わったものも、作り直す
      painter.dispose();
      this.#painters.delete(layer);
      this.#painters.forEach((other) => other.forget?.(painter));
    }
    const before = this.#anchor, anchor = this.#findAnchor();
    if (anchor && anchor.role !== before && before !== 'dem') this.#rebase();
    else if (!layers.length) this.#anchor = null;

    const footprints = [];
    for (const layer of layers.toReversed()) {
      if (!this.#painters.has(layer)) this.#addPainter(layer);
      if (layer.type !== 'dem') continue;
      const footprint = `${layer.extent}`;           // 同じ範囲のラスタは、同じ面として塗り重ねる
      if (!footprints.includes(footprint)) footprints.push(footprint);
      this.#painters.get(layer).setOffset(-2 * footprints.indexOf(footprint));
    }
    if (this.is3d && !this.project.hasRelief) {
      this.toggleMode();
      this.emit('flattened');
    }
    if (anchor && !before) this.zoomTo(this.project.extent(), { animate: false });
    this.requestRender();
  }

  /** レイヤの描き方。ファイルの見つからないレイヤは描かない */
  #painterClass(layer) {
    if (layer.type === 'dem') return layer.kind === 'dem' ? DemTerrain : CanopyTerrain;
    return { tile: TilePainter, photo: PhotoPainter, vector: VectorPainter, flow: FlowPainter }[layer.type];
  }

  #addPainter(layer) {
    const { rig: { origin }, project } = this, Painter = this.#painterClass(layer);
    if (!Painter) return;
    const painter = layer.type === 'dem' ? new Painter(layer, origin, this.renderer.extensions.has('OES_texture_float_linear'), () => this.requestRender())
      : new Painter(layer, layer.type === 'tile' ? { store: this.tiles, grid: this.grid } : { origin, project, requestRender: () => this.requestRender() });
    this.#painters.set(layer, Object.assign(painter, { kind: layer.kind }));
  }

  /** 描画用の座標の原点にするもの：足場になるラスタ（なければ、範囲のあるレイヤ） */
  #findAnchor() {
    const { footing: { rasters: [base] }, layers } = this.project;
    if (base) return { role: base.kind, extent: base.extent, z: base.stats.min };
    const other = layers.find((l) => l.extent);
    return other && { role: 'other', extent: other.extent, z: 0 };
  }

  /** 描画用の座標の原点と座標系を決め直し、すべての描画の部品を作り直す。center：データがないときの原点（省くと、その系の真ん中を全体表示する） */
  #rebase(center = null) {
    const { epsg, layers } = this.project, { rig } = this;
    const marks = [...this.#marks].map(([name, { layer }]) => [name, layer]);
    [...this.#painters.values(), ...this.#marks.values()].forEach((painter) => painter.dispose());
    this.#painters.clear();
    this.#marks.clear();
    if (!epsg) return;
    const anchor = this.#findAnchor(), [west, south, east, north] = anchor?.extent ?? zoneExtent(epsg);
    this.#anchor = anchor?.role ?? null;
    rig.origin = center && !anchor ? { ...center, z: 0 } : { e: (west + east) / 2, n: (south + north) / 2, z: anchor?.z ?? 0 };
    this.grid = new TileGrid(epsg, rig.origin);
    marks.forEach(([name, spec]) => this.mark(name, spec));
    if (!anchor && !center) this.zoomTo([west, south, east, north], { animate: false });
    if (layers.length) this.#syncLayers();
  }

  /** 地点 p（pick の結果）のあたりでの、画面の 1px の長さ m */
  metersPerPixelAt(p) {
    const { rig } = this;
    return this.is3d ? rig.eye().distanceTo(rig.toLocal({ ...p, z: p.height })) / rig.pixelsPerRadian : rig.metersPerPixel;
  }

  /**
   * 一時的な図形（選択の強調・描きかけの線など）を、すべてのレイヤの上に描く。name（MARK_ORDER のどれか）ごとに1つ。
   * spec = { geometry, features: [{ shape }], style, categories（塗り分けるとき。どちらも VectorLayer と同じ） }。null で消す
   */
  mark(name, spec) {
    let painter = this.#marks.get(name);
    if (!spec) {
      painter?.dispose();
      this.#marks.delete(name);
    } else if (painter) {
      painter.layer = { ...spec, shown: true, opacity: 1 };
      painter.applyStyle();
      painter.rebuild();
    } else {
      painter = new VectorPainter({ ...spec, shown: true, opacity: 1 }, { origin: this.rig.origin, project: this.project, requestRender: () => this.requestRender() });
      this.#marks = new Map([...this.#marks, [name, painter]].sort(([a], [b]) => MARK_ORDER.indexOf(a) - MARK_ORDER.indexOf(b)));
    }
    this.requestRender();
  }

  // ---- 地面の高さ・画面の点の位置 ----

  /** DEM のない所の地面の標高 */
  get #floor() {
    const { footing } = this.project;
    return footing.exists ? Math.min(...footing.rasters.map(({ stats }) => stats.min)) - FLOOR_GAP : this.rig.origin.z;
  }

  /** 3D で手前に見えている、ラスタの面の標高（値のある一番上のレイヤの面。立てた木があれば、その上）。base：そこの地面の標高（なければ null） */
  #topAt(e, n, base) {
    let face = null, tree = null;
    for (const layer of this.project.layers) {
      if (layer.type !== 'dem' || !layer.shown || !layer.opacity) continue;
      const { kind, style } = layer, stands = kind === 'dcm' && style.stands;
      if ((face !== null && !stands) || (base === null && kind !== 'dsm')) continue;
      const value = layer.heightAt(e, n);
      if (value === null) continue;
      if (!stands) face = kind === 'dsm' ? value : kind === 'dcm' ? base + Math.max(0, value) : base;
      else if (value >= style.least) tree = Math.max(tree ?? -Infinity, base + value);
    }
    face ??= base;
    return tree === null ? face : Math.max(face, tree);
  }

  /** 描いている面の標高。何も描いていない所は null。onTop が false なら、木や表層を透かして、足場（地面）だけを見る */
  #surfaceAt(e, n, onTop = true) {
    const { footing, hasDem } = this.project, foot = footing.heightAt(e, n) ?? (footing.exists ? null : this.#floor);
    return onTop ? this.#topAt(e, n, foot ?? (hasDem ? null : this.#floor)) : foot;
  }

  /** 点・線・面を選ぶ・描くときの、画面の点の下の地点（木や表層を透かして、地面の上の地点を返す。値は pick と同じ） */
  pickGround(px, py) { return this.pick(px, py, false); }

  /** 画面の点（px）の下の地点 { e, n, z（地面の標高。なければ null）, height（描いている面の標高） }。3D で空を指しているときは null */
  pick(px, py, onTop = true) {
    const { rig, project } = this, ray = rig.ray(px, py), flat = rig.exaggeration === 0;
    const hit = flat ? null : this.#hitTerrain(ray, onTop);
    if (hit) return hit;
    const floor = this.#floor, point = rig.onPlane(ray, flat ? 0 : rig.levelOf(floor));
    if (!point) return null;
    if (flat) return { ...point, z: project.heightAt(point.e, point.n), height: project.footing.heightAt(point.e, point.n) ?? floor };
    const region = this.#region();
    const inside = Math.hypot(point.e - rig.origin.e - region.x, rig.origin.n - point.n - region.z) < region.radius;
    return inside ? { ...point, z: null, height: floor } : null;
  }

  /** 光線が地形（と、その上の木や表層）に当たる所。少しずつ進めて面の下に入った所を探し、二分法で詰める */
  #hitTerrain({ from, dir }, onTop) {
    const { rig, project } = this, { origin } = rig;
    const box = this.#bounds(onTop);
    if (!box) return null;
    box.expandByScalar(0.01);
    const range = clipRay(from, dir, box);
    if (!range) return null;
    const at = (t) => ({ e: origin.e + from.x + dir.x * t, n: origin.n - from.z - dir.z * t });
    const above = (t) => {     // 地面からの高さ（地形のない所は null）
      const p = at(t), z = this.#surfaceAt(p.e, p.n, onTop);
      return z === null ? null : from.y + dir.y * t - rig.levelOf(z);
    };
    const wooded = onTop && project.woods.some((l) => l.shown && l.opacity);      // 木は細いので、通り抜けないよう細かく進む
    let t = range[0], before = null;
    for (let i = 0; i < 20000 && t <= range[1]; i++) {
      const gap = above(t);
      if (gap !== null && gap <= 0 && before !== null) {
        let low = before, high = t;
        for (let k = 0; k < 40; k++) {
          const mid = (low + high) / 2, g = above(mid);
          if (g === null || g > 0) low = mid; else high = mid;
        }
        const p = at(high);
        return { ...p, z: project.heightAt(p.e, p.n), height: this.#surfaceAt(p.e, p.n, onTop) };
      }
      before = gap !== null && gap > 0 ? t : null;
      t += Math.max(0.1, t * 0.0005, gap === null ? t * 0.001 : Math.abs(gap) * (wooded ? 0.08 : 0.25));
    }
    return null;
  }

  /** 足場（地面）と、木や表層（onTop が false なら、足場だけ）をすべて含む外枠（描画用の座標。なければ null） */
  #bounds(onTop = true) {
    const { rig, project: { ground, footing, woods } } = this, { origin } = rig;
    const box = new THREE.Box3(), top = ground.length ? Math.max(...ground.map((dem) => dem.stats.max)) : this.#floor;
    const include = ({ extent: [west, south, east, north] }, low, high) => {
      box.expandByPoint(new THREE.Vector3(west - origin.e, rig.levelOf(low), origin.n - north));
      box.expandByPoint(new THREE.Vector3(east - origin.e, rig.levelOf(high), origin.n - south));
    };
    for (const layer of [...footing.rasters, ...woods.filter((l) => onTop && l.shown)]) {
      const { min, max } = layer.stats;
      if (layer.kind === 'dcm') include(layer, top, top + Math.max(0, max)); else include(layer, min, max);
    }
    return box.isEmpty() ? null : box;
  }

  /** 3D で背景図を敷く範囲（円） */
  #region() {
    const box = this.#bounds();
    const x = box ? (box.min.x + box.max.x) / 2 : 0, z = box ? (box.min.z + box.max.z) / 2 : 0;
    const radius = box ? Math.hypot(box.max.x - box.min.x, box.max.z - box.min.z) * SURROUND : 1000;
    return { x, z, radius, box: [x - radius, z - radius, x + radius, z + radius] };
  }

  /** 2D でいま画面に見えている範囲 [西, 南, 東, 北]（3D では null） */
  viewExtent() {
    if (this.is3d) return null;
    const { width, height } = this.rig;
    const points = [[0, 0], [width, 0], [0, height], [width, height]].map(([x, y]) => this.rig.onPlane(this.rig.ray(x, y), 0));
    const e = points.map((p) => p.e), n = points.map((p) => p.n);
    return [Math.min(...e), Math.min(...n), Math.max(...e), Math.max(...n)];
  }

  // ---- 視点の操作 ----

  /** 地点 p（pick の結果）が、画面の点（px, py）の下に来るように動かす */
  dragTo(p, px, py) {
    const { rig } = this;
    const q = rig.onPlane(rig.ray(px, py), rig.levelOf(p.height));
    if (!q) return;
    // 3D で地平線の近くをつかむと一気に飛ぶので、1回に動く量を抑える
    const limit = this.is3d ? Math.min(1, rig.distance / Math.hypot(p.e - q.e, p.n - q.n)) : 1;
    rig.target.e += (p.e - q.e) * limit;
    rig.target.n += (p.n - q.n) * limit;
    this.#moved();
  }

  /** 画面の点の下の地点（空なら、見ている中心） */
  grab(px, py) {
    const { target } = this.rig;
    return this.pick(px, py) ?? { ...target, height: target.z };
  }

  /** 画面の点の下の地点を動かさずに、拡大・縮小する（factor が 1 未満で拡大） */
  zoomAt(px, py, factor) {
    const { rig } = this;
    const limited = clamp(rig.distance * factor, rig.distanceFor(MIN_MPP), this.#maxDistance()) / rig.distance;
    const { e, n, height } = this.grab(px, py);
    rig.zoomAbout({ e, n, z: height }, limited);
    this.#moved();
  }

  zoomBy(factor) { this.zoomAt(this.rig.width / 2, this.rig.height / 2, factor); }

  /** 画面の大きさに対する割合で動かす（矢印キー用） */
  panBy(fx, fy) {
    const { rig } = this, move = rig.metersPerPixel * rig.height;
    const s = Math.sin(rig.azimuth), c = Math.cos(rig.azimuth);
    rig.target.e += (fx * c + fy * s) * move;
    rig.target.n += (fy * c - fx * s) * move;
    this.#moved();
  }

  /** 3D の視点を回す（ラジアン） */
  rotateBy(azimuth, pitch) {
    const { rig } = this;
    rig.azimuth += azimuth;
    rig.pitch = clamp(rig.pitch + pitch, 0, MAX_PITCH);
    this.#moved();
  }

  /** 縮尺を 1:denominator にする */
  setScale(denominator) {
    const { rig } = this;
    this.#fly({ distance: clamp(rig.distanceFor(denominator * PX_M), rig.distanceFor(MIN_MPP), this.#maxDistance()) }, FLY_MS);
  }

  /** 1px が metersPerPixel になる大きさにする。画面の真ん中が範囲 extent の外なら、範囲の真ん中へ移る */
  zoomToResolution(metersPerPixel, [west, south, east, north]) {
    const { rig, project } = this, { e, n } = rig.target, inside = e >= west && e <= east && n >= south && n <= north;
    const center = inside ? { e, n } : { e: (west + east) / 2, n: (south + north) / 2 };
    this.#fly({ ...center, z: project.footing.heightAt(center.e, center.n) ?? this.#floor, distance: Math.max(rig.distanceFor(metersPerPixel), rig.distanceFor(MIN_MPP)) }, FLY_MS);
  }

  /** 範囲 [西, 南, 東, 北] が画面いっぱいに入るようにする。点のように小さい範囲では、幅 least m を見せる */
  zoomTo([west, south, east, north], { animate = true, least = 20 } = {}) {
    const { rig, project } = this;
    const e = (west + east) / 2, n = (south + north) / 2, wide = Math.max(east - west, least) / 2, tall = Math.max(north - south, least) / 2;
    const { low, high } = this.#heights([west, south, east, north]);
    const distance = rig.distanceToFit(wide, tall, this.is3d ? (high - low) / 2 * this.exaggeration : 0);
    const z = project.footing.exists ? (low + high) / 2 : rig.origin.z;
    this.#fly({ e, n, z, distance: distance * FIT_MARGIN }, animate ? FLY_MS : 0);
  }

  /** 範囲の中の地面（足場）の、最低・最高の標高 */
  #heights(extent) {
    const ranges = this.project.footing.rasters.map((raster) => raster.rangeWithin(extent)).filter(Boolean);
    if (!ranges.length) return { low: this.#floor, high: this.#floor };
    return { low: Math.min(...ranges.map((r) => r[0])), high: Math.max(...ranges.map((r) => r[1])) };
  }

  zoomToAll() {
    const { project } = this, extent = project.extent() ?? (project.epsg && zoneExtent(project.epsg));
    if (extent) this.zoomTo(extent);
  }

  /** 画面の上を北に向ける */
  faceNorth() { this.#fly({ azimuth: 0 }, FLY_MS); }

  /** 3D の高さの強調を変える（視点が動いている途中なら、その行き先のまま） */
  setExaggeration(value) {
    this.exaggeration = nearestExaggeration(value);
    this.emit('exaggeration');
    if (this.is3d) this.#fly(this.#goal, FLY_MS);
  }

  /** 2D ⇄ 3D：画面中央の地点と縮尺を保ったまま、地形を立ち上げる・平らに戻す */
  toggleMode() {
    const { rig } = this;
    this.mode = this.is3d ? '2d' : '3d';
    this.emit('mode');
    if (this.is3d) {
      rig.target.z = this.project.footing.heightAt(rig.target.e, rig.target.n) ?? this.#floor;
      this.#fly({ pitch: TILT }, SWITCH_MS);
    } else {
      this.#fly({}, SWITCH_MS);
    }
  }

  /** 視点の記録（.ygis に保存する） */
  getState() {
    const { target, metersPerPixel, pitch, azimuth } = this.rig;
    return { mode: this.mode, target: { ...target }, metersPerPixel, pitch, azimuth, exaggeration: this.exaggeration };
  }

  /** 記録した視点に戻す */
  setState({ mode, target, metersPerPixel, pitch, azimuth, exaggeration }) {
    this.exaggeration = nearestExaggeration(+exaggeration || 1);
    this.mode = mode === '3d' && this.project.hasRelief ? '3d' : '2d';
    this.emit('exaggeration');
    this.emit('mode');
    this.#fly({ ...target, distance: this.rig.distanceFor(metersPerPixel), ...(this.is3d ? { pitch, azimuth } : {}) }, 0);
  }

  #maxDistance() {
    const { project, rig } = this, extent = project.extent();
    const size = extent ? Math.max(extent[2] - extent[0], extent[3] - extent[1], 100) * 8 : 1000;
    const widest = !this.is3d && project.layers.some((l) => l.type === 'tile') ? WIDEST : 0;
    return rig.distanceFor(Math.max(size, widest) / rig.height);
  }

  /** 視点を動かしたあとの整え：3D では見ている中心を地面の上に置き直し、カメラが地面にもぐらないようにする */
  #moved() {
    const { rig } = this, { target, origin } = rig;
    if (!this.#anchor && this.project.epsg && !this.moving && Math.hypot(target.e - origin.e, target.n - origin.n) > ORIGIN_REACH && rig.metersPerPixel * rig.height < ORIGIN_REACH) {
      this.#rebase(target);
    }
    if (this.is3d && !this.moving) {
      const hit = this.pick(rig.width / 2, rig.height / 2);
      if (hit) {
        const center = { e: hit.e, n: hit.n, z: hit.height };
        rig.distance = rig.eye().distanceTo(rig.toLocal(center));
        rig.target = center;
      }
      for (let i = 0; i < 90 && this.#clearance() < Math.max(1.5, rig.distance * 0.02) && rig.pitch > 0; i++) {
        rig.pitch = Math.max(0, rig.pitch - 0.0175);
      }
    }
    this.requestRender();
  }

  /** カメラの、真下の面（地面か、その上の木や表層）からの高さ */
  #clearance() {
    const { rig } = this, eye = rig.eye();
    return eye.y - rig.levelOf(this.#surfaceAt(rig.origin.e + eye.x, rig.origin.n - eye.z) ?? this.#floor);
  }

  /**
   * いまの視点から goal まで、なめらかに動かす。拡大・縮小は、いつも同じ割合で進める（近づくほど速く見える、ということがないように）。
   * 見ている中心は、それに合わせて進める。カメラは行き先まで一直線に動き、行き先のものは、画面の上を、寄り道せずに真ん中へ来る。
   */
  #fly(goal, ms) {
    const { rig } = this;
    this.#flight = null;
    this.#goal = {};
    const read = () => ({ ...rig.target, distance: Math.log(rig.distance), pitch: rig.pitch, azimuth: rig.azimuth, exaggeration: rig.exaggeration });
    const write = (s) => Object.assign(rig, {
      target: { e: s.e, n: s.n, z: s.z }, distance: Math.exp(s.distance), pitch: s.pitch, azimuth: s.azimuth, exaggeration: s.exaggeration,
    });
    rig.azimuth = Math.atan2(Math.sin(rig.azimuth), Math.cos(rig.azimuth));   // 近い方へ回す
    // どの移動でも、2D・3D の姿勢（3D では高さの強調、2D では真上から・北が上）には必ずたどり着くようにする
    const pose = this.is3d ? { exaggeration: this.exaggeration } : { pitch: 0, azimuth: 0, exaggeration: 0 };
    const from = read(), to = { ...from, ...pose, ...goal };
    if (goal.distance) to.distance = Math.log(goal.distance);
    if (!ms || reduceMotion.matches || this.#wake) {
      write(to);
      this.#moved();
      return;
    }
    const start = performance.now(), growth = to.distance - from.distance;
    /** 距離が割合 k まで変わったときに、見ている中心の進む割合（どちらも同じだけ進めると、カメラの道すじが曲がる） */
    const along = (k) => (Math.abs(growth) < 1e-6 ? k : Math.expm1(growth * k) / Math.expm1(growth));
    this.#goal = goal;
    this.#flight = (now) => {
      const t = clamp((now - start) / ms, 0, 1), k = ease(t), center = along(k);
      write(Object.fromEntries(Object.keys(from).map((key) => [key, t === 1 ? to[key] : from[key] + (to[key] - from[key]) * (key in rig.target ? center : k)])));
      if (t === 1) {
        this.#flight = null;
        this.#goal = {};
        this.#moved();
      }
    };
    this.requestRender();
  }

  // ---- 描画 ----

  /**
   * 画面の地図を描くのを休む（印刷レイアウトを開いている間）。描き直しが必要になるたびに、代わりに wake() を呼ぶ。null で、また描き始める。
   * 休んでいる間の視点の移動は、途中を見せずに、すぐ終える
   */
  pause(wake) {
    this.#wake = wake;
    if (wake && this.#flight) this.#flight(Infinity);
    this.requestRender();
  }

  requestRender() {
    if (this.#wake) { this.#wake(); return; }
    this.#frame ||= requestAnimationFrame((now) => {
      this.#frame = 0;
      this.#flight?.(now);
      this.#drawn = now;
      this.#render();
      if (this.#flight) this.requestRender(); else this.#keepMoving();
    });
  }

  /**
   * 動いているもの（水の流れ）が見えている間は、視点が止まっていても描き続ける（視点は変わらないので、'view' は知らせない）。
   * 描くのに時間のかかる端末では、1回おきに休んで、ほかの操作を重くしない
   */
  #keepMoving() {
    if (this.#tick || this.#wake || ![...this.#painters.values()].some((painter) => painter.isLively)) return;
    this.#tick = requestAnimationFrame((now) => {
      const passed = now - this.#drawn;
      this.#tick = 0;
      if (!this.#wake && !this.#frame && passed > 0) {
        if (!this.#rested) this.#lag += (Math.min(passed, LAG_LIMIT) - this.#lag) * 0.1;
        this.#rested = !this.#rested && this.#lag > SLOW_MS;
        if (!this.#rested) {
          this.#drawn = now;
          this.#paint(this.#viewInfo(), true);
        }
      }
      this.#keepMoving();
    });
  }

  #resize() {
    const { clientWidth: width, clientHeight: height } = this.host;
    if (!width || !height) return;
    const { rig } = this, scale = rig.metersPerPixel, before = rig.height > 1;
    this.renderer.setPixelRatio(window.devicePixelRatio);
    this.renderer.setSize(width, height);
    rig.width = width;
    rig.height = height;
    if (before) rig.distance = rig.distanceFor(scale);   // 画面の大きさが変わっても縮尺は変えない
    this.#render();
  }

  /** レイヤの描画に使う、いまの視点の情報。pixelRatio：1px を、いくつの点で描くか、sharp：背景図のタイルを、1px に合う細かさの何倍まで細かくするか */
  #viewInfo(pixelRatio = window.devicePixelRatio, sharp = pixelRatio >= 1.5 ? 1.4 : 1) {
    const { rig, project } = this, eye = rig.eye(), flat = rig.exaggeration === 0;
    const bounds = this.#bounds(), region = this.#region(), floor = rig.levelOf(this.#floor), ceiling = bounds?.max.y ?? floor;
    const clearance = Math.max(this.#clearance(), rig.distance * 0.002);
    let far = rig.distance * 2;
    if (bounds) {
      const surrounded = !flat && project.layers.some((l) => l.type !== 'dem');
      const reach = surrounded ? region.radius : bounds.getSize(new THREE.Vector3()).length() / 2;
      far = Math.max(far, eye.distanceTo(bounds.getCenter(new THREE.Vector3())) + reach);
    }
    const near = Math.max(far / 60000, Math.min(rig.distance, clearance) * 0.2);
    rig.apply(near, far * 1.01);
    const { camera, pixelsPerRadian, width, height } = rig;
    const frustum = new THREE.Frustum().setFromProjectionMatrix(
      new THREE.Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse));
    const box = new THREE.Box3();
    const halfWidth = width * rig.metersPerPixel / 2, halfHeight = height * rig.metersPerPixel / 2, focus = rig.toLocal(rig.target);
    return {
      eye, clearance, near, frustum, flat, floor, floorHeight: this.#floor, region, focus, pixelsPerRadian, width, height,
      exaggeration: rig.exaggeration, metersPerPixel: rig.metersPerPixel, pixelRatio, sharp,
      box: [focus.x - halfWidth, focus.z - halfHeight, focus.x + halfWidth, focus.z + halfHeight],
      isVisible: ([x0, z0, x1, z1]) => frustum.intersectsBox(box.set(new THREE.Vector3(x0, floor, z0), new THREE.Vector3(x1, ceiling, z1))),
      sizeOnScreen: ([x0, z0, x1, z1], size) => size * pixelsPerRadian
        / Math.max(1e-3, Math.hypot(Math.max(x0 - eye.x, 0, eye.x - x1), Math.max(z0 - eye.z, 0, eye.z - z1), clearance)),
    };
  }

  #render() {
    this.#paint(this.#viewInfo(), true);
    this.emit('view');
  }

  /**
   * 画面とは別の所（target）に、別の視点（rig。真上から見た 2D）で、レイヤだけを描く（紙に出す地図。paper.js）。画面の表示は変わらない（3D を見ている間でも、2D で描ける）。
   * → 背景図のタイルなどの具合 { waiting（まだ届いていないタイルと、まだできていない線や面の形の数）, failed（取り寄せられなかったタイルの数） }
   */
  paintOn(target, rig, pixelRatio, sharp) {
    const { rig: screen, renderer } = this;
    this.rig = rig;
    renderer.setRenderTarget(target);
    try {
      return this.#paint(this.#viewInfo(pixelRatio, sharp), false);
    } finally {
      renderer.setRenderTarget(null);
      this.rig = screen;
    }
  }

  /** レイヤを下から順に塗り重ねる。onScreen：画面に描くか（一時的な図形と水の流れも描き、背景図の不調をレイヤに知らせる） → 背景図のタイルなどの具合（paintOn と同じ） */
  #paint(view, onScreen) {
    const { rig, project, renderer } = this, tiles = { waiting: 0, failed: 0 };

    const { forward, right, up } = rig.spread(), sky = this.backdrop.material.uniforms;
    sky.uForward.value = forward;
    sky.uRight.value = right;
    sky.uUp.value = up;
    sky.uSky.value = clamp(rig.pitch / TILT, 0, 1);
    this.plain.visible = !view.flat;
    this.plain.position.set(view.region.x, view.floor, view.region.z);
    this.plain.scale.setScalar(view.region.radius);

    this.tiles.begin();
    const grounds = project.ground.map((dem) => this.#painters.get(dem));
    for (const [layer, painter] of this.#painters) {
      if (!(painter instanceof DemTerrain)) continue;
      const order = project.ground.findIndex(({ raster }) => raster === layer.raster);
      painter.update(view, grounds.slice(0, order).filter((upper) => upper.overlaps(painter)), project.ground.includes(layer));
    }
    for (const [layer, painter] of this.#painters) if (painter instanceof CanopyTerrain) painter.update(view, grounds, project.trees.includes(layer));
    const marks = onScreen ? [...this.#marks.values()] : [];
    marks.forEach((painter) => painter.update(view));

    const draw = (part) => renderer.render(part, rig.camera);
    renderer.clear();
    draw(this.backdrop);
    if (!view.flat) {
      draw(this.plain);
      grounds.forEach((terrain) => { draw(terrain.depth); draw(terrain.wall); });
    }
    // 奥行きの記録に、いま入っている面（depth か、その一部を抜いたもの）。塗るレイヤに合わせて入れ替える
    const depthOf = (terrain) => terrain.depth, isRisen = (layer) => { const painter = this.#painters.get(layer); return painter.group.visible && painter.rises; };
    const foot = (grounds.length ? grounds : project.footing.rasters.filter(isRisen).map((layer) => this.#painters.get(layer))).map(depthOf);      // 線や面・一時的な図形は、木に隠れると読めないので、足場だけに合わせる
    let standing = grounds.map(depthOf);
    const stand = (wanted) => {
      if (view.flat) return;
      if (standing.some((depth) => !wanted.includes(depth))) {
        renderer.clearDepth();
        draw(this.plain);
        standing = [];
      }
      wanted.filter((depth) => !standing.includes(depth)).forEach(draw);
      standing = wanted;
    };
    // 上のラスタにすっかり隠れる表層（DSM・DCM）は、塗らない（塗ると、尾根の向こう側で、木の先だけが見えてしまう）
    const rasters = project.layers.filter((l) => l.type === 'dem').map((l) => this.#painters.get(l));
    const isBuried = (painter) => painter.rises && !painter.isForest
      && rasters.slice(0, rasters.indexOf(painter)).some((upper) => upper.group.visible && !upper.isForest && upper.layer.opacity === 1 && upper.hides(painter));
    let risen = [];                      // ここまでに塗った、地面とは別の形の面（DSM・DCM・立てた森）
    for (const layer of project.layers.toReversed()) {
      const painter = this.#painters.get(layer);
      if (!painter?.group.visible || isBuried(painter) || (layer.type === 'flow' && !onScreen)) continue;
      if (painter instanceof ImagePainter) {
        const under = [...grounds, ...risen], tally = painter.update(view, under);
        if (tally) {
          tiles.waiting += tally.waiting;
          tiles.failed += tally.failed;
          if (onScreen) this.#report(layer, tally);
        }
        stand(under.map(depthOf));
      } else if (['vector', 'flow'].includes(layer.type)) {
        tiles.waiting += painter.update(view) ?? 0;
        stand(foot);
      } else if (!view.flat) {
        // ラスタどうしは、同じ場所では上のレイヤが手前に見えるよう、重なる所の下の面を抜いておく（立てた森だけは、上にあるラスタも隠す）
        const isFace = painter.rises && !painter.isForest;
        stand([...grounds.map((ground) => (isFace ? ground.depthUnder(painter) : ground.depth)), ...risen.map((face) => (face.isForest && !isFace ? face.depth : face.depthUnder(painter))), ...(painter.rises ? [painter.depth] : [])]);
        if (!painter.isForest) risen = risen.filter((face) => face.isForest || !painter.hides(face));
        if (painter.rises) risen.push(painter);
      }
      draw(painter.group);
    }
    if (marks.length) stand(foot);          // 重ねるものがなければ、奥行きを描き直さない
    marks.forEach((painter) => draw(painter.group));
    this.tiles.end();
    return tiles;
  }

  /** 背景図が1枚も表示できないとき、レイヤに理由を付ける */
  #report(layer, { ready, failed, waiting }) {
    const trouble = ready || !failed ? (ready || !waiting ? '' : layer.trouble)
      : navigator.onLine ? 'タイルを読み込めません。URL と、配信元の設定（CORS）を確認してください。'
        : 'オフラインのため、保存済みのタイルだけを表示しています。';
    if (trouble === layer.trouble) return;
    layer.trouble = trouble;
    this.project.emit('style', layer);
  }
}

/** 光線が箱の中を通る区間 [入る所, 出る所]（通らなければ null） */
function clipRay(from, dir, box) {
  let near = 0, far = Infinity;
  for (const axis of ['x', 'y', 'z']) {
    const a = (box.min[axis] - from[axis]) / dir[axis], b = (box.max[axis] - from[axis]) / dir[axis];
    if (Number.isNaN(a) || Number.isNaN(b)) continue;
    near = Math.max(near, Math.min(a, b));
    far = Math.min(far, Math.max(a, b));
  }
  return near < far ? [near, far] : null;
}
