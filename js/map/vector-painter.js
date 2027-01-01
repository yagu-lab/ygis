/**
 * ベクタレイヤ（点・線・面）の描画。
 *  線：ラスタの細かさで区切って、地面（core/surface.js）の高さに載せ、画面の上で一定の太さの帯にする。
 *  面：3D では、面の形の柱で、地面を切り抜いた所だけに色を塗る（ステンシル）。斜面でも浮いたり埋まったりしない。
 *  点：画面の上で一定の大きさの、縁の付いた丸（編集の印では、＋ の形もある）。3D では地面の上か、フィールドの標高に置く。
 *  色の違うものごと（カテゴリ色ならカテゴリごと、段階なら階級ごと、単一色なら全体で1つ）に部（part）に分けて持ち、すべての塗り → すべての線 の順に重ねる。
 *  線と面の形は、場所ごとのかたまり（vector-pieces.js）で持つ。頂点の多いレイヤでは、見えている所から順に裏側で作り、できるまでは、前の形か、細かさの違う形を見せておく。
 *  レイヤのほか、選択の強調や描きかけの線など、同じ形のもの { geometry, features, style, shown, opacity } も描ける。
 */
import * as THREE from '../../lib/three.min.js';
import { inNaturalOrder } from '../layers/categories.js';
import { colorsOf, hasFill, heightsOf, widestOf, widthOf } from '../layers/vector-layer.js';
import { unitRgb } from './color-ramps.js';
import { COUNT_BITS, ERASE, ONCE, SCREEN_SHAPE, WALL_BIT } from './raster-terrain.js';
import { FILL_FRAGMENT, FILL_VERTEX, LINE_FRAGMENT, LINE_VERTEX, POINT_FRAGMENT, POINT_VERTEX, SCREEN_VERTEX } from './shaders.js';
import { makeShape, room } from './shape-pool.js';
import { instanced, split } from './vector-pieces.js';
import { lengthOf, shapeOf } from './vector-shapes.js';

export const LIFT_PX = 5;                // 地面に埋もれないよう、画面のこの px に当たる長さだけカメラへ寄せる
const MARGIN = 5;                 // 面の柱を、地形の上下にはみ出させる長さ m
const MAJOR = 2.2;                // 計曲線の太さ（ふつうの線の何倍か）
const FINE_PX = 0.5;              // 頂点の多いレイヤを間引くときに、許す違い（画面の px）
const LAST = 1e6;                 // 最後に塗るものの順番
const BUSY_MS = 12;               // 裏側から届いた形を、1回の描画の中で用意する時間の目安

const material = (vertexShader, fragmentShader, uniforms, options = {}) => new THREE.ShaderMaterial({
  glslVersion: THREE.GLSL3, vertexShader, fragmentShader, uniforms, transparent: true, depthWrite: false, side: THREE.DoubleSide, ...options,
});

export class VectorPainter {
  group = new THREE.Group();
  #scene = null;                  // いま描いているもの（#renew で作る）
  #before = null;                 // 作り直している間だけ、代わりに見せておく、前のもの
  #stale = 'all';                 // 作り直しが要るか（'all' すべて、'edited' 編集した所だけ、'' 要らない）
  #footing = null;                // 3D 用の形を載せた地面（Project.footing）

  /** context = { origin（描画用の座標の原点）, project, requestRender } */
  constructor(layer, { origin, project, requestRender }) {
    Object.assign(this, { layer, origin, project, requestRender });
    this.uniforms = {                    // どの部にも共通のもの
      uViewport: { value: new THREE.Vector2(1, 1) }, uBase: { value: origin.z }, uExaggeration: { value: 0 }, uNear: { value: 1 }, uLift: { value: 0 },
      uOpacity: { value: 1 }, uFillOpacity: { value: 1 }, uSize: { value: 1 }, uPlus: { value: false }, uMargin: { value: MARGIN },
    };
    // 柱の裏側・表側のうち、地面に隠れる回数を数える（DEM の縁の壁は除く）。差が残った所が「面の中の地面」
    const count = (side, op) => material(FILL_VERTEX, FILL_FRAGMENT, this.uniforms, {
      side, colorWrite: false, stencilWrite: true, stencilFunc: THREE.EqualStencilFunc, stencilFuncMask: WALL_BIT, stencilWriteMask: COUNT_BITS, stencilZFail: op,
    });
    this.countMaterials = [count(THREE.BackSide, THREE.IncrementWrapStencilOp), count(THREE.FrontSide, THREE.DecrementWrapStencilOp)];
    this.eraseMaterial = material(SCREEN_VERTEX, FILL_FRAGMENT, this.uniforms, { ...ERASE, colorWrite: false });
    this.applyStyle();
  }

  /** 部に分けて、それぞれの色と材質を用意する → [{ value, features, width（線の太さ px）, own（その部だけの色と太さ）, materials }]。重なりの順は、いつも値の順（凡例の並べ替えで、地図の見え方は変わらない） */
  #sort() {
    const { layer: { geometry, features, categories }, uniforms } = this;
    return inNaturalOrder(categories ?? [{ value: null, features }]).map((part) => {
      const own = { uColor: { value: new THREE.Vector3() }, uFillColor: { value: new THREE.Vector3() }, uWidth: { value: 1 } }, all = { ...uniforms, ...own }, majorWidth = { value: 1 };      // majorWidth：等高線の計曲線の太さ
      const materials = geometry === 'point' ? { point: material(POINT_VERTEX, POINT_FRAGMENT, all) } : {
        line: material(LINE_VERTEX, LINE_FRAGMENT, all, ONCE), major: material(LINE_VERTEX, LINE_FRAGMENT, { ...all, uWidth: majorWidth }, ONCE),
        fill: material(FILL_VERTEX, FILL_FRAGMENT, all, { depthTest: false }),
        paint: material(FILL_VERTEX, FILL_FRAGMENT, all, { ...ERASE, stencilFunc: THREE.NotEqualStencilFunc, side: THREE.BackSide }),      // 数えた印の残っている所に塗って、印を消す
      };
      return { value: part.value, features: part.features.filter((f) => f.shape), own, majorWidth, materials };
    });
  }

  /** 部ごとの色と太さを、いまの設定に合わせる */
  #tint() {
    const { layer } = this, categories = new Map(layer.categories?.map((category) => [category.value, category]));
    this.#scene.parts.forEach((part) => {
      const category = categories.get(part.value), { line, fill } = colorsOf(layer, category);
      part.width = widthOf(layer, category);
      part.own.uColor.value.fromArray(unitRgb(line));
      part.own.uFillColor.value.fromArray(unitRgb(fill));
    });
  }

  applyStyle() {
    const { style, opacity, shown, geometry } = this.layer, u = this.uniforms, { majorField, majorStep, categorized, categoryField, graded, gradeField, classes, heightField } = style;
    this.group.visible = shown && opacity > 0;
    u.uOpacity.value = opacity;
    u.uFillOpacity.value = style.fill ? opacity * style.fillOpacity : 0;
    const key = JSON.stringify([geometry, majorField, majorStep, heightField, graded ? [gradeField, classes.limits] : [categorized, categoryField]]);
    if (this.key !== key) this.rebuild();           // 太く描く等高線か、塗り分けのもとか、点を置く高さが変わった
    this.key = key;
    if (!this.#stale) this.#tint();
  }

  /** 地物や塗り分けが変わったとき、次に描くときに、形を作り直す。isEdited：地物を編集しただけか（変わっていない所の形は、そのまま使う） */
  rebuild(isEdited = false) { this.#stale = isEdited && this.#stale !== 'all' ? 'edited' : 'all'; }

  /** → 見えている所の、まだできていない形の数 */
  update(view) {
    const { layer: { style }, uniforms: u, project: { footing } } = this, ratio = view.pixelRatio;
    u.uViewport.value.set(view.width * ratio, view.height * ratio);
    u.uExaggeration.value = view.exaggeration;
    u.uNear.value = view.near;
    u.uLift.value = view.flat ? 0 : LIFT_PX / view.pixelsPerRadian;
    u.uSize.value = style.size * ratio;
    u.uPlus.value = !!style.plus;

    if (this.#stale) this.#renew();
    if (footing !== this.#footing) {     // 地面が変わった
      [this.#scene, this.#before].forEach((scene) => { if (scene) this.#clear(scene, 'draped'); });
      this.#footing = footing;
    }
    const waiting = this.#show(this.#scene, view);
    if (this.#before && waiting) this.#show(this.#before, view, true);
    else if (this.#before) {
      this.#discard(this.#before);
      this.#before = null;
    }
    this.#scene.root.visible = !this.#before;
    return waiting;
  }

  /** 部に分けて、形のかたまりを用意し直す。scene = { root, groups: { flat, draped }（2D 用と 3D 用の形を入れる所）, parts, ほかは split の結果 } */
  #renew() {
    const { layer: { geometry, fields, style }, origin } = this, parts = this.#sort(), old = this.#scene, isEdited = this.#stale === 'edited' && old.isLarge;
    // 等高線は、切りのよい標高のものだけを太くする
    const column = style.majorStep > 0 ? fields.findIndex((f) => f.name === style.majorField) : -1;
    const isMajor = ({ values }) => { const k = values[column] / style.majorStep; return Math.abs(k - Math.round(k)) < 1e-6; };
    const looks = (features) => (column < 0 ? [['line', features]] : [['line', features.filter((f) => !isMajor(f))], ['major', features.filter(isMajor)]]);
    const groups = geometry === 'point' ? [] : parts.flatMap((part) => looks(part.features).map(([look, features]) => ({ part, look, features })));
    const scene = { root: new THREE.Group(), groups: { flat: new THREE.Group(), draped: new THREE.Group() }, parts, ...split(groups, geometry, origin, isEdited ? old.pieces : []) };
    scene.root.add(...Object.values(scene.groups));
    if (geometry !== 'point') Object.values(scene.groups).forEach((group) => this.#put(group, SCREEN_SHAPE, this.eraseMaterial, LAST));
    this.group.add(scene.root);
    if (isEdited) this.#discard({ ...old, pieces: [] });          // 使い回すものは、split が引き継いでいる
    else if (this.#before) this.#discard(old);
    else this.#before = old;
    this.#scene = scene;
    this.#stale = '';
    this.#tint();
  }

  /** scene の、見えている所の形を見せる → まだできていない形の数。isBefore：いまある形を見せるだけにするか */
  #show(scene, view, isBefore = false) {
    const { layer, project: { footing: surface } } = this, { geometry, style, opacity } = layer, { parts, pieces, groups, isLarge } = scene, ratio = view.pixelRatio, mode = view.flat ? 'flat' : 'draped';
    for (const { width, own, majorWidth, materials: { line, major, point } } of parts) {
      own.uWidth.value = width * ratio;
      majorWidth.value = own.uWidth.value * MAJOR;
      for (const m of [line, major, point]) if (m) m.depthTest = !view.flat;
      for (const m of [line, major]) if (m) m.stencilWrite = opacity < 1;
    }
    for (const [name, group] of Object.entries(groups)) group.visible = name === mode;
    const ground = { surface, floor: view.floorHeight };
    if (geometry === 'point') { this.#placePoints(scene, mode, ground); return 0; }

    groups[mode].children[0].visible = opacity < 1;         // 重ね塗りを防ぐ印を、最後に消すもの（#renew）
    const start = performance.now(), isFilled = hasFill(layer), margin = (widestOf(layer) * MAJOR / 2 + 1) * view.metersPerPixel, lacking = [], later = [];
    const limitAt = (box) => FINE_PX * (view.flat ? view.metersPerPixel : 1 / view.sizeOnScreen(box, 1)), widest = FINE_PX * Math.max(scene.width / view.width, scene.height / view.height);       // widest：全体を見るときに、省いてよい違い m
    for (const piece of pieces) {
      const { box: [x0, z0, x1, z1], levels, arrived } = piece, isSeen = !isLarge || view.isVisible([x0 - margin, z0 - margin, x1 + margin, z1 + margin]);
      if (arrived && !isBefore && performance.now() - start < BUSY_MS) {
        piece.add(arrived, ground);
        Object.assign(piece, { arrived: null, isOrdered: false });
      }
      const cell = isLarge ? piece.cellFor(limitAt(piece.box)) : 0;
      let { level, isFine } = piece.choose(mode, cell, isFilled);
      if (!isLarge && !isFine && !isBefore) {
        ground.step ??= view.flat ? 0 : piece.stepOn(surface, pieces.reduce((sum, each) => sum + lengthOf(each.gather()), 0));
        level = piece.add({ mode, cell, isFilled, shape: shapeOf(piece.gather(), { cell, isFlat: view.flat, isFilled }) }, ground);
        isFine = true;
      }
      if (isSeen && !isFine && !piece.isFailed) lacking.push([piece, cell]);
      if (!isSeen && !level) later.push([piece, piece.cellFor(widest)]);
      for (const each of levels[mode]) {
        const isShown = isSeen && each === level;
        if (isShown) each.used = start;
        if (isShown && !each.meshes.length) this.#dress(scene, piece, each, mode);
        each.meshes.forEach((mesh) => { mesh.visible = isShown && (mesh.geometry === each.fill ? isFilled : style.width > 0); });
      }
    }
    // 見えている所の次に、見えていない所の粗い形も作っておく（縮小したときに、すぐ見えるように）
    if (!isBefore) for (const [piece, cell] of [...lacking, ...later]) if (!piece.isOrdered && !piece.isFailed && room()) this.#order(piece, { mode, cell, isFilled });
    if (pieces.some(({ arrived }) => arrived)) this.requestRender();
    return lacking.length;
  }

  /** 形を、裏側に頼む。届いたら描き直す（形にするのは #show） */
  async #order(piece, { mode, cell, isFilled }) {
    const options = { cell, isFlat: mode === 'flat', isFilled };
    piece.isOrdered = true;
    try {
      piece.arrived = { mode, cell, isFilled, shape: await makeShape(piece.gather(), options).catch(() => shapeOf(piece.gather(), options)) };        // 裏側が使えなければ、ここで作る
    } catch (error) {
      console.error(error);
      piece.isFailed = true;
    }
    this.requestRender();
  }

  /** 形 level を描くもの（メッシュ）を用意する */
  #dress({ parts, groups }, { part, look }, level, mode) {
    const { fill, paint } = part.materials, at = parts.indexOf(part), order = at * 2, above = (parts.length + at) * 2;
    const fills = !level.fill ? [] : mode === 'flat' ? [[fill, order]] : [...this.countMaterials.map((each) => [each, order]), [paint, order + 1]];
    level.meshes = [...fills.map(([each, k]) => this.#put(groups[mode], level.fill, each, k)), this.#put(groups[mode], level.line, part.materials[look], above + (look === 'major' ? 1 : 0))];
  }

  /** order：塗る順（小さいものから） */
  #put(group, shape, look, order) {
    const mesh = new THREE.Mesh(shape, look);
    mesh.frustumCulled = false;
    mesh.renderOrder = order;
    group.add(mesh);
    return mesh;
  }

  #placePoints({ parts, groups }, mode, { surface, floor }) {
    const { layer, origin } = this, heights = mode === 'draped' && heightsOf(layer);
    if (groups[mode].children.length) return;
    const levelAt = (feature, x, y) => (mode === 'flat' ? 0 : heights?.(feature) ?? surface.heightAt(x, y) ?? floor);
    parts.forEach(({ features, materials }, i) => this.#put(groups[mode], instanced({ aAt: features.flatMap((feature) => feature.shape.flatMap(([x, y]) => [x - origin.e, levelAt(feature, x, y), origin.n - y])) }), materials.point, i));
  }

  /** scene の、2D 用か 3D 用の形を片づける */
  #clear({ pieces, groups }, mode) {
    pieces.forEach((piece) => piece.clear(mode));
    if (this.layer.geometry !== 'point') return;
    groups[mode].children.forEach((mesh) => mesh.geometry.dispose());
    groups[mode].clear();
  }

  #discard(scene) {
    Object.keys(scene.groups).forEach((mode) => this.#clear(scene, mode));
    scene.parts.forEach(({ materials }) => Object.values(materials).forEach((each) => each.dispose()));
    scene.root.removeFromParent();
  }

  dispose() {
    [this.#scene, this.#before].forEach((scene) => { if (scene) this.#discard(scene); });
    [...this.countMaterials, this.eraseMaterial].forEach((each) => each.dispose());
  }
}
