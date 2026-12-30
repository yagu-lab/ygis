/**
 * 地面になるラスタ（DEM）の描画：塗り分け・陰影の面と、縁から下ろす壁（地面の断面）。
 *  ほかの DEM と重なっている所では、レイヤパネルで上にある DEM の形だけを使う。下の DEM は、そこに穴をあけ（cover）、色だけを上の DEM の面に貼る。
 */
import * as THREE from '../../lib/three.min.js';
import { NODE_CELLS } from '../io/dem-format.js';
import { addNodes, BLANK, byteTexture, ONCE, RasterTerrain, showNodes, WALL_BIT } from './raster-terrain.js';
import { DEPTH_FRAGMENT, RELIEF_FRAGMENT, WALL_FRAGMENT } from './shaders.js';

const MAX_EDGE_NODES = 1024;
const MAX_COVER = 4e6;            // 重なりの表のセル数の上限（超えるときは、何セルかをまとめる）
const CORNERS = [[0.5, 0.5], [0.01, 0.01], [0.99, 0.01], [0.01, 0.99], [0.99, 0.99]];

/** 区画の4辺（西・北・東・南）から下ろす壁の帯 */
function wallGeometry() {
  const position = [], index = [], n = NODE_CELLS;
  [(k) => [0, k], (k) => [k, 0], (k) => [n, k], (k) => [k, n]].forEach((at, side) => {
    for (let k = 0; k <= n; k++) {
      const v = position.length / 3;
      position.push(...at(k), side * 2, ...at(k), side * 2 + 1);
      if (k < n) index.push(v, v + 1, v + 2, v + 2, v + 1, v + 3);
    }
  });
  const geometry = new THREE.InstancedBufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(position, 3));
  geometry.setIndex(index);
  return geometry;
}

/** layer のうち、uppers（上にある DEM）で覆われているセルの表 → { data（覆われていれば 255）, w, h, step（1マスが何セル分か） }。すき間ができないよう、マス全体が覆われている所だけを数える */
function coverOf({ drawn: { w, h, rx, ry }, x0, y0 }, uppers) {
  const step = Math.max(1, Math.ceil(Math.sqrt(w * h / MAX_COVER))), width = Math.ceil(w / step), height = Math.ceil(h / step), data = new Uint8Array(width * height);
  const wide = rx * step, tall = ry * step, limit = (value, size) => Math.max(0, Math.min(size, value));
  for (const upper of uppers) {
    const [west, south, east, north] = upper.extent;
    const columns = [limit(Math.floor((west - x0) / wide), width), limit(Math.ceil((east - x0) / wide), width)], rows = [limit(Math.floor((y0 - north) / tall), height), limit(Math.ceil((y0 - south) / tall), height)];
    for (let j = rows[0]; j < rows[1]; j++) {
      for (let i = columns[0]; i < columns[1]; i++) {
        if (CORNERS.every(([u, v]) => upper.valueAt(x0 + (i + u) * wide, y0 - (j + v) * tall) !== null)) data[j * width + i] = 255;
      }
    }
  }
  return { data, w: width, h: height, step };
}

export class DemTerrain extends RasterTerrain {
  wall = new THREE.Group();     // 縁の壁（色付き）
  #edges = 0;
  #uppers = null;               // 重なっている、上の DEM（DemTerrain の一覧）
  #parts = [];                  // 上の DEM に貼る面

  constructor(layer, origin, smooth) {
    super(layer, origin, smooth);
    this.uniforms.uFloor = { value: 0 };
    this.skins = [{ uniforms: this.uniforms, defines: {} }];
    this.wallGeometry = wallGeometry();
    this.edgeNodes = addNodes(this.wallGeometry, MAX_EDGE_NODES);
    this.mesh(this.wall, {
      fragmentShader: WALL_FRAGMENT, defines: { WALL: '' }, stencilWrite: true, stencilRef: WALL_BIT, stencilZPass: THREE.ReplaceStencilOp,
    }, this.wallGeometry);
    this.#build([]);
  }

  /** 上の DEM が変わったとき、面と、重なりの表を作り直す */
  #build(uppers) {
    const { uniforms: u } = this;
    this.clearMeshes();
    this.#dropCover();
    this.#uppers = uppers;
    this.mesh(this.depth, { fragmentShader: DEPTH_FRAGMENT, colorWrite: false });
    this.mesh(this.depth, { fragmentShader: WALL_FRAGMENT, defines: { WALL: '' }, colorWrite: false }, this.wallGeometry);
    this.mesh(this.group, { fragmentShader: RELIEF_FRAGMENT, depthWrite: false, ...(uppers.length && ONCE) });
    this.#parts = uppers.map((upper) => this.layOn(upper, { fragmentShader: RELIEF_FRAGMENT }));
    if (uppers.length) {
      const { data, w, h, step } = coverOf(this.layer, uppers.map(({ layer }) => layer));
      u.uCover.value = byteTexture(data, w, h);
      u.uCoverStep.value = step;
      this.addEraser();
    }
    this.applyStyle();
    this.setOffset(this.offset);
  }

  #dropCover() {
    const { uCover } = this.uniforms;
    if (uCover.value !== BLANK) uCover.value.dispose();
    uCover.value = BLANK;
  }

  /** uppers：重なっている、上の DEM（DemTerrain の一覧）、isUsed：3D の地面として使うか（レイヤは非表示でも使う。DEM を複製したレイヤは、色を塗るだけ） */
  update(view, uppers, isUsed) {
    if (!isUsed && !this.group.visible) return;
    if (uppers.length !== this.#uppers.length || uppers.some((upper, i) => upper !== this.#uppers[i])) this.#build(uppers);
    this.#edges = 0;
    this.uniforms.uFloor.value = view.floor;
    this.uniforms.uGroundLevel.value = view.floorHeight;
    for (const { ground, mesh: { material } } of this.#parts) material.polygonOffsetFactor = material.polygonOffsetUnits = ground.offset;
    this.selectNodes(view);
    showNodes(this.wallGeometry, this.edgeNodes, this.#edges);
  }

  levelsOf(low, high, box, onEdge) {
    const [bottom, top] = super.levelsOf(low, high);
    return [onEdge ? this.view.floor : bottom, top];
  }

  setOffset(offset) {
    super.setOffset(offset);
    for (const { material } of this.wall.children) material.polygonOffsetFactor = material.polygonOffsetUnits = offset;
  }

  addEdge(node) {
    if (this.#edges < MAX_EDGE_NODES) this.edgeNodes.array.set(node, this.#edges++ * 3);
  }

  dispose() {
    super.dispose();
    this.#dropCover();
    this.wallGeometry.dispose();
    for (const mesh of this.wall.children) mesh.material.dispose();
  }
}
