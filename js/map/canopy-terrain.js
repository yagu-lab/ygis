/**
 * 地面（DEM）の上に重ねる、数値のラスタ（DSM・DCM・SLOPE・その他）の描画。
 *  3D での高さは、種類で決まる：SLOPE・その他は、写真と同じように地面に貼り付ける。DSM は、自分の値（表層の標高）の高さ。DCM は「地面の標高＋木の高さ」（地面がなければ、平らな面の上の木の高さ）。
 *  「森の立体化」を ON にした DCM は、同じ高さに、森らしい塗り方で立てる。
 *  面は、役目ごとに分けて持つ：
 *   onto  ：SLOPE・その他を、地面に貼る面（DEM ごとに1枚ずつ。その範囲だけを描く）
 *   face  ：DSM・DCM の、表層の形の面（DCM は、DEM ごとに1枚ずつ）
 *   flat  ：DSM のほかのラスタを、地面のない所に、平らに敷く面
 *   stand ：地面の上に立てる森（DEM ごとに1枚ずつ）
 *   beyond：立てているときに、地面のない所に平らに敷く森
 */
import * as THREE from '../../lib/three.min.js';
import { shareOf, Surface } from '../core/surface.js';
import { boundaryAt, studyForest } from '../analysis/forest.js';
import { forestPixels } from './color-ramps.js';
import { byteTexture, colorTexture, RasterTerrain } from './raster-terrain.js';
import { DEPTH_FRAGMENT, FOREST_FRAGMENT, RELIEF_FRAGMENT } from './shaders.js';

const FOREST_COLORS = colorTexture(forestPixels(), 2);
const UNKNOWN = byteTexture(new Uint8Array([128]), 1, 1);       // 天然林か人工林か、まだ分からないとき（どこも真ん中の値）
const FOREST = ['stand', 'beyond'];                              // 森として描く面

export class CanopyTerrain extends RasterTerrain {
  rises = false;                // いま、地面とは別の、自分の形の面を描いているか
  isForest = false;             // いま、森として立てて描いているか
  #grounds = null;              // いま下に敷いている地面（DemTerrain の一覧）
  #parts = [];                  // 描く面 { role（上の説明）, ground, mesh, depth（自分の形を持つ面の、奥行き）, skin }
  #asked = false;               // 森の下ごしらえを頼んだか
  #filled = null;               // 測量の抜けの穴を埋めた表（森として描くときだけ使う）

  /** redraw()：あとから届いた結果を、画面に出すとき */
  constructor(layer, origin, smooth, redraw) {
    super(layer, origin, smooth);
    this.redraw = redraw;
    Object.assign(this.uniforms, {
      uForest: { value: FOREST_COLORS }, uTallest: { value: Math.max(5, Math.ceil(layer.stats.high)) },
      uSpecies: { value: UNKNOWN }, uSpeciesScale: { value: new THREE.Vector2(1, 1) }, uBoundary: { value: 0 },
    });
    this.applyStyle();
  }

  applyStyle() {
    const { layer: { style, drawn }, uniforms: u } = this, { stands } = style;
    super.applyStyle();
    u.uBoundary.value = boundaryAt(style.balance);
    if (stands && !this.#asked) this.#study();
    this.useLevels((stands && this.#filled) || drawn.levels);
  }

  /** 測量の抜けの穴を埋めた表と、天然林・人工林の見分けの結果を受け取って、森を描くのに使う */
  async #study() {
    const { layer: { raster }, uniforms: u } = this;
    this.#asked = true;
    const found = await studyForest(raster);
    if (!found || this.disposed) return;
    const { species: { data, w, h, width, height }, levels } = found;
    this.#filled = levels;
    u.uSpecies.value = byteTexture(data, w, h, true);
    u.uSpeciesScale.value.set(raster.drawn.rx / width, raster.drawn.ry / height);
    this.applyStyle();
    this.redraw();
  }

  /** grounds：地面の DemTerrain の一覧（先に update しておくこと）、stands：立体化するか */
  update(view, grounds, stands) {
    if (!this.group.visible) return;
    const under = grounds.filter((ground) => ground.overlaps(this));
    if (!this.#grounds || under.length !== this.#grounds.length || under.some((ground, i) => ground !== this.#grounds[i])) this.#build(under, grounds.length > 0);
    this.uniforms.uGroundLevel.value = view.floorHeight;
    this.isForest = stands && !view.flat;
    this.uniforms.uLeast.value = this.isForest ? this.layer.style.least : 0;
    for (const { role, ground, mesh, depth } of this.#parts) {
      mesh.visible = this.isForest === FOREST.includes(role);
      if (depth) depth.visible = mesh.visible;
      if (role === 'onto') mesh.material.polygonOffsetFactor = mesh.material.polygonOffsetUnits = ground.offset;
    }
    this.skins = this.#parts.filter(({ depth, mesh }) => depth && mesh.visible).map(({ skin }) => skin);
    this.rises = !view.flat && this.skins.length > 0;
    this.selectNodes(view);
  }

  /** 地面ごとに面を作る。hasGround：DEM が1枚でもあるか（なければ、一番低い高さの上に立てる） */
  #build(grounds, hasGround) {
    this.clearMeshes();
    this.#grounds = grounds;
    const { layer, smooth } = this, relief = { fragmentShader: RELIEF_FRAGMENT }, forest = { fragmentShader: FOREST_FRAGMENT, defines: smooth ? { SMOOTH: '' } : {} };
    const withDepth = (made) => ({ ...made, depth: this.mesh(this.depth, { fragmentShader: DEPTH_FRAGMENT, ...made.skin, colorWrite: false }) });
    const part = (role, ground, look) => {
      const stands = role === 'stand' || role === 'face', made = { role, ...this.layOn(ground, { ...look, stands }) };
      return stands ? withDepth(made) : made;
    };
    if (layer.kind === 'dsm') {
      this.#parts = [withDepth({ role: 'face', ground: null, skin: { uniforms: this.uniforms, defines: {} }, mesh: this.mesh(this.group, { ...relief, depthWrite: false }) })];
    } else {
      const leaks = shareOf(new Surface(grounds.map((ground) => ground.layer)), layer) < 1, isTree = layer.kind === 'dcm', under = hasGround ? grounds : [null];      // leaks：地面のない所に、はみ出しているか
      this.#parts = [
        ...(isTree ? under : grounds).map((ground) => part(isTree ? 'face' : 'onto', ground, relief)),
        ...(leaks && (hasGround || !isTree) ? [part('flat', null, relief)] : []),
        ...(isTree ? under.map((ground) => part('stand', ground, forest)) : []),
        ...(isTree && hasGround && leaks ? [part('beyond', null, forest)] : []),
      ];
    }
    this.addEraser();
    this.setOffset(this.offset);
  }

  levelsOf(low, high, [x0, z0, x1, z1]) {
    const { origin, view, layer: { kind } } = this;
    if (kind === 'dsm') return super.levelsOf(low, high);
    if (kind !== 'dcm') return [view.floor, view.floor];
    const ranges = this.#grounds.map((ground) => ground.layer.boundsWithin([origin.e + x0, origin.n - z1, origin.e + x1, origin.n - z0])).filter(Boolean);
    const bottom = Math.min(view.floorHeight, ...ranges.map((r) => r[0])), top = Math.max(view.floorHeight, ...ranges.map((r) => r[1]));
    return super.levelsOf(bottom, top + Math.max(0, high));
  }

  dispose() {
    super.dispose();
    this.disposed = true;
    const { uSpecies } = this.uniforms;
    if (uSpecies.value !== UNKNOWN) uSpecies.value.dispose();
  }
}
