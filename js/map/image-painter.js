/**
 * 画像（背景図のタイル・写真）の描画の土台。
 *  2D：平らに敷く。3D：地面（DEM）と、この画像より下に立てた森の面に貼り、地形のない所は一番低い高さに平らに敷く。
 *  描く画像1枚 = { key, box: [x0, z0, x1, z1], center: [x, z], size（1辺の長さ m） }（描画用の座標）。広げた部品が、次のものを決める：
 *   shapeOf(1枚) → 平らに敷く形（BufferGeometry）、fitOf(1枚) → 地面の位置から画像の中の位置を求める、2次式の係数（tile-grid.js の fit と同じ並び）、fades：3D で、遠くを薄く消していくか
 */
import * as THREE from '../../lib/three.min.js';
import { DRAPE_FRAGMENT, FLAT_TILE_FRAGMENT, FLAT_TILE_VERTEX, TERRAIN_VERTEX } from './shaders.js';

const KEEP_MESHES = 300;
const PATCH_NODES = 128;          // 地形の区画を、一度にまとめて描く数
const WHOLE = [0, 0, 1];          // 画像の全体を使う

export class ImagePainter {
  group = new THREE.Group();
  fades = false;
  #flats = new Map();             // 画像の key → 平らな面
  #patches = new Map();           // 地形の skin → 地形に貼る面の一覧（使い回す）

  constructor(layer) {
    this.layer = layer;
    this.applyStyle();
  }

  applyStyle() {
    this.group.visible = this.layer.shown && this.layer.opacity > 0;
  }

  /** view：map-view.js の視点の情報、terrains：貼る相手（DemTerrain・CanopyTerrain）の一覧、images = [{ tile（1枚）, texture, window（画像の中で使う範囲。省くと全体） }] */
  paint(view, terrains, images) {
    for (const mesh of this.#flats.values()) mesh.visible = false;
    images.forEach((item) => this.#showFlat(item, view));
    if (this.#flats.size > KEEP_MESHES) this.#dropFlats();

    for (const patches of this.#patches.values()) patches.used = 0;
    const skins = terrains.flatMap((terrain) => terrain.skins);
    if (!view.flat) terrains.forEach((terrain) => terrain.skins.forEach((skin) => images.forEach((item) => this.#showDraped(item, terrain, skin))));
    for (const [skin, patches] of this.#patches) {
      if (skins.includes(skin)) patches.forEach((mesh, i) => { mesh.visible = i < patches.used; });
      else this.#dropPatches(skin);
    }
  }

  #showFlat({ tile, texture, window }, view) {
    let mesh = this.#flats.get(tile.key);
    if (mesh) this.#flats.delete(tile.key);        // 最近使ったものを後ろへ並べ直す
    else {
      mesh = new THREE.Mesh(this.shapeOf(tile), this.#material(FLAT_TILE_VERTEX, FLAT_TILE_FRAGMENT, { uLevel: { value: 0 }, uFade: { value: new THREE.Vector4() } }));
      mesh.frustumCulled = false;
      this.group.add(mesh);
    }
    this.#flats.set(tile.key, mesh);
    const u = this.#dress(mesh, texture, window);
    u.uLevel.value = view.floor;
    if (view.flat || !this.fades) u.uFade.value.set(0, 0, 1e9, 2e9);
    else u.uFade.value.set(view.region.x, view.region.z, view.region.radius * 0.7, view.region.radius);
    mesh.material.depthTest = !view.flat;
  }

  /** 地形の区画のうち、画像に掛かるものへ貼る */
  #showDraped({ tile, texture, window }, terrain, skin) {
    const [x0, z0, x1, z1] = tile.box, chosen = [];
    for (let k = 0; k < terrain.count; k++) {
      const b = terrain.boxes, i = k * 4;
      if (b[i] < x1 && b[i + 2] > x0 && b[i + 1] < z1 && b[i + 3] > z0) chosen.push(k);
    }
    for (let at = 0; at < chosen.length; at += PATCH_NODES) {
      const mesh = this.#patch(terrain, skin), nodes = mesh.geometry.attributes.aNode;
      const part = chosen.slice(at, at + PATCH_NODES);
      part.forEach((k, i) => nodes.array.set(terrain.nodes.array.subarray(k * 3, k * 3 + 3), i * 3));
      nodes.needsUpdate = true;
      mesh.geometry.instanceCount = part.length;
      const u = this.#dress(mesh, texture, window);
      u.uTile.value.set(tile.center[0], tile.center[1], tile.size);
      u.uFit.value = this.fitOf(tile);
      mesh.material.polygonOffsetFactor = mesh.material.polygonOffsetUnits = terrain.offset;
    }
  }

  #patch(terrain, skin) {
    if (!this.#patches.has(skin)) this.#patches.set(skin, Object.assign([], { used: 0 }));
    const patches = this.#patches.get(skin);
    if (patches.used === patches.length) {
      const geometry = new THREE.InstancedBufferGeometry();
      geometry.setAttribute('position', terrain.geometry.attributes.position);     // 網目は地形と共有する
      geometry.setIndex(terrain.geometry.index);
      geometry.setAttribute('aNode', new THREE.InstancedBufferAttribute(new Float32Array(PATCH_NODES * 3), 3).setUsage(THREE.DynamicDrawUsage));
      const material = this.#material(TERRAIN_VERTEX, DRAPE_FRAGMENT, {
        ...skin.uniforms, uTile: { value: new THREE.Vector3() }, uFit: { value: null },
      }, { defines: { DRAPE: '', ...skin.defines }, polygonOffset: true });
      const mesh = new THREE.Mesh(geometry, material);
      mesh.frustumCulled = false;
      this.group.add(mesh);
      patches.push(mesh);
    }
    return patches[patches.used++];
  }

  #material(vertexShader, fragmentShader, uniforms, options = {}) {
    return new THREE.ShaderMaterial({
      glslVersion: THREE.GLSL3, vertexShader, fragmentShader, transparent: true, depthWrite: false, side: THREE.DoubleSide, ...options,
      uniforms: { ...uniforms, uImage: { value: null }, uWindow: { value: new THREE.Vector3() }, uOpacity: { value: 1 } },
    });
  }

  /** 画像と不透明度を面に設定して、表示する */
  #dress(mesh, texture, window = WHOLE) {
    const { uniforms } = mesh.material;
    uniforms.uImage.value = texture;
    uniforms.uWindow.value.fromArray(window);
    uniforms.uOpacity.value = this.layer.opacity;
    mesh.visible = true;
    return uniforms;
  }

  #dropFlats() {
    for (const [key, mesh] of this.#flats) {
      if (this.#flats.size <= KEEP_MESHES) break;
      if (mesh.visible) continue;
      this.#remove(mesh);
      this.#flats.delete(key);
    }
  }

  #dropPatches(skin) {
    for (const mesh of this.#patches.get(skin)) {
      mesh.geometry.deleteAttribute('position');     // 地形と共有しているものは捨てない
      mesh.geometry.setIndex(null);
      this.#remove(mesh);
    }
    this.#patches.delete(skin);
  }

  #remove(mesh) {
    this.group.remove(mesh);
    mesh.geometry.dispose();
    mesh.material.dispose();
  }

  dispose() {
    this.#flats.forEach((mesh) => this.#remove(mesh));
    [...this.#patches.keys()].forEach((skin) => this.#dropPatches(skin));
  }
}
