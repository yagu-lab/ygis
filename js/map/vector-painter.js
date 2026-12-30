/**
 * ベクタレイヤ（点・線・面）の描画。
 *  線：ラスタの細かさで区切って、地面（core/surface.js）の高さに載せ、画面の上で一定の太さの帯にする。
 *  面：3D では、面の形の柱で、地面を切り抜いた所だけに色を塗る（ステンシル）。斜面でも浮いたり埋まったりしない。
 *  点：画面の上で一定の大きさの、縁の付いた丸（編集の印では、＋ の形もある）。3D では地面の上か、フィールドの標高に置く。
 *  色の違うものごと（カテゴリ色ならカテゴリごと、段階なら階級ごと、単一色なら全体で1つ）に部（part）に分けて持ち、すべての塗り → すべての線 の順に重ねる。
 *  レイヤのほか、選択の強調や描きかけの線など、同じ形のもの { geometry, features, style, shown, opacity } も描ける。
 */
import * as THREE from '../../lib/three.min.js';
import { growBox, linesOf, signedArea } from '../core/geometry.js';
import { inNaturalOrder } from '../layers/categories.js';
import { colorsOf, hasFill, heightsOf, widthOf } from '../layers/vector-layer.js';
import { unitRgb } from './color-ramps.js';
import { COUNT_BITS, ERASE, ONCE, SCREEN_SHAPE, WALL_BIT } from './raster-terrain.js';
import { FILL_FRAGMENT, FILL_VERTEX, LINE_FRAGMENT, LINE_VERTEX, POINT_FRAGMENT, POINT_VERTEX, SCREEN_VERTEX } from './shaders.js';

const MAX_PIECES = 400000;        // 3D の線を区切る数の上限
export const LIFT_PX = 5;                // 地面に埋もれないよう、画面のこの px に当たる長さだけカメラへ寄せる
const MARGIN = 5;                 // 面の柱を、地形の上下にはみ出させる長さ m
const HAIR = 1e-6;                // ラスタの縁のちょうど上の点を、内側のセルに入れるためにずらす長さ m
const PROBES = 6;                 // 面の範囲にラスタのない所がないか、縦横この数の点で調べる
const MAJOR = 2.2;                // 計曲線の太さ（ふつうの線の何倍か）

const material = (vertexShader, fragmentShader, uniforms, options = {}) => new THREE.ShaderMaterial({
  glslVersion: THREE.GLSL3, vertexShader, fragmentShader, uniforms, transparent: true, depthWrite: false, side: THREE.DoubleSide, ...options,
});

export class VectorPainter {
  group = new THREE.Group();
  #parts = null;                  // 色の違うものごとの { value, features, width（線の太さ px）, own（その部だけの色と太さ）, materials }
  #flat = null;                   // 2D 用の形 { group, fills, lines, erase }
  #draped = null;                 // 3D 用の形
  #footing = null;                // 3D 用の形を載せた地面（Project.footing）

  /** context = { origin（描画用の座標の原点）, project } */
  constructor(layer, { origin, project }) {
    Object.assign(this, { layer, origin, project });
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

  /** 部に分けて、それぞれの色と材質を用意する。重なりの順は、いつも値の順（凡例の並べ替えで、地図の見え方は変わらない） */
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
    if (!this.#parts) return;
    const { layer } = this, categories = new Map(layer.categories?.map((category) => [category.value, category]));
    this.#parts.forEach((part) => {
      const category = categories.get(part.value), { line, fill } = colorsOf(layer, category);
      part.width = widthOf(layer, category);
      part.own.uColor.value.fromArray(unitRgb(line));
      part.own.uFillColor.value.fromArray(unitRgb(fill));
    });
  }

  applyStyle() {
    const { style, opacity, shown } = this.layer, u = this.uniforms, { majorField, majorStep, categorized, categoryField, graded, gradeField, classes, heightField } = style;
    this.group.visible = shown && opacity > 0;
    u.uOpacity.value = opacity;
    u.uFillOpacity.value = style.fill ? opacity * style.fillOpacity : 0;
    const key = JSON.stringify([majorField, majorStep, heightField, graded ? [gradeField, classes.limits] : [categorized, categoryField]]);
    if (this.key !== key) this.rebuild();           // 太く描く等高線か、塗り分けのもとか、点を置く高さが変わった
    this.key = key;
    this.#tint();
  }

  /** 地物が変わったとき、形を作り直す */
  rebuild() {
    this.#discard(this.#flat);
    this.#discard(this.#draped);
    this.#parts?.forEach(({ materials }) => Object.values(materials).forEach((m) => m.dispose()));
    this.#flat = this.#draped = this.#parts = null;
  }

  update(view) {
    const { layer, uniforms: u } = this, { style, opacity } = layer, ratio = view.pixelRatio;
    u.uViewport.value.set(view.width * ratio, view.height * ratio);
    u.uExaggeration.value = view.exaggeration;
    u.uNear.value = view.near;
    u.uLift.value = view.flat ? 0 : LIFT_PX / view.pixelsPerRadian;
    u.uSize.value = style.size * ratio;
    u.uPlus.value = !!style.plus;

    const { footing } = this.project;
    if (footing !== this.#footing) {     // 地面が変わった
      this.#discard(this.#draped);
      this.#draped = null;
      this.#footing = footing;
    }
    if (!this.#parts) {
      this.#parts = this.#sort();
      this.#tint();
    }
    if (view.flat) this.#flat ??= this.#build(null);
    else this.#draped ??= this.#build(footing, view.floorHeight);
    for (const { width, own, majorWidth, materials: { line, major, point } } of this.#parts) {
      own.uWidth.value = width * ratio;
      majorWidth.value = own.uWidth.value * MAJOR;
      for (const m of [line, major, point]) if (m) m.depthTest = !view.flat;
      for (const m of [line, major]) if (m) m.stencilWrite = opacity < 1;
    }
    for (const [set, on] of [[this.#flat, view.flat], [this.#draped, !view.flat]]) {
      if (!set) continue;
      set.group.visible = on;
      set.fills.forEach((mesh) => { mesh.visible = hasFill(layer); });
      set.lines.forEach((mesh) => { mesh.visible = style.width > 0; });
      if (set.erase) set.erase.visible = opacity < 1;
    }
  }

  /** 描く形を作る。surface があれば、その高さに載せる */
  #build(surface, floor) {
    const { layer, origin } = this, { geometry, fields, style } = layer, parts = this.#parts;
    const set = { group: new THREE.Group(), fills: [], lines: [], erase: null };
    const put = (shape, look) => {
      const mesh = new THREE.Mesh(shape, look);
      mesh.frustumCulled = false;
      mesh.renderOrder = set.group.children.length;      // 作った順に塗る
      set.group.add(mesh);
      return mesh;
    };
    const heightAt = (x, y) => surface.heightAt(x, y) ?? surface.heightAt(x - HAIR, y + HAIR) ?? floor;             // 東と南の縁の上の点は、そのままでは、外側のセルに入る
    const place = (x, y) => [x - origin.e, surface ? heightAt(x, y) : 0, origin.n - y];
    if (geometry === 'point') {
      const heights = surface && heightsOf(layer);
      const placeAll = (feature) => {
        const height = heights?.(feature) ?? null;
        return feature.shape.flatMap(([x, y]) => (height === null ? place(x, y) : [x - origin.e, height, origin.n - y]));
      };
      for (const { features, materials } of parts) put(instanced({ aAt: features.flatMap(placeAll) }), materials.point);
    } else {
      for (const { features, materials } of geometry === 'polygon' ? parts : []) {
        const shape = fillGeometry(features.flatMap((f) => f.shape), origin, surface && ((rings) => spanOf(rings, surface, floor)));
        set.fills.push(...(surface ? [...this.countMaterials, materials.paint] : [materials.fill]).map((m) => put(shape, m)));
      }
      // 等高線は、切りのよい標高のものだけを太くする
      const column = style.majorStep > 0 ? fields.findIndex((f) => f.name === style.majorField) : -1;
      const isMajor = ({ values }) => { const k = values[column] / style.majorStep; return Math.abs(k - Math.round(k)) < 1e-6; };
      const linesFrom = (list) => list.flatMap(({ shape }) => linesOf(geometry, shape));
      const groups = parts.flatMap(({ features, materials: { line, major } }) => (column < 0 ? [[linesFrom(features), line]] : [[linesFrom(features.filter((f) => !isMajor(f))), line], [linesFrom(features.filter(isMajor)), major]]));
      const step = surface?.exists ? stepOf(groups.flatMap(([lines]) => lines), surface) : Infinity;
      set.lines = groups.map(([lines, look]) => put(instanced(cutLines(lines, place, step, floor)), look));
      set.erase = put(SCREEN_SHAPE, this.eraseMaterial);
    }
    this.group.add(set.group);
    return set;
  }

  #discard(set) {
    if (!set) return;
    this.group.remove(set.group);
    set.group.children.forEach((mesh) => mesh.geometry.dispose());
  }

  dispose() {
    this.rebuild();
    [...this.countMaterials, this.eraseMaterial].forEach((m) => m.dispose());
  }
}

/** 同じ四角形を、並びの数だけ描く形。lists：名前 → 値の並び（1つあたり数値3つ。違うものは sizes に書く） */
export function instanced(lists, sizes = {}) {
  const geometry = new THREE.InstancedBufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute([0, -1, 0, 1, -1, 0, 1, 1, 0, 0, 1, 0], 3));
  geometry.setIndex([0, 1, 2, 0, 2, 3]);
  for (const [name, list] of Object.entries(lists)) {
    const size = sizes[name] ?? 3;
    geometry.setAttribute(name, new THREE.InstancedBufferAttribute(list instanceof Float32Array ? list : new Float32Array(list), size));
    geometry.instanceCount = list.length / size;
  }
  return geometry;
}

/** 地面に載せる線を区切る長さ：ラスタのセルの長さ（線がとても長いときは粗め） */
function stepOf(lines, surface) {
  let total = 0;
  for (const line of lines) for (let i = 1; i < line.length; i++) total += Math.hypot(line[i][0] - line[i - 1][0], line[i][1] - line[i - 1][1]);
  return Math.max(Math.min(...surface.rasters.map((raster) => raster.rx)), total / MAX_PIECES);
}

/** 線の一覧 → 長さ step ごとに区切った、両端の並び { aFrom, aTo } */
function cutLines(lines, place, step, floor) {
  const from = [], to = [];
  for (const line of lines) {
    let last = place(...line[0]);
    for (let i = 1; i < line.length; i++) {
      const [x0, y0] = line[i - 1], dx = line[i][0] - x0, dy = line[i][1] - y0;
      const count = Math.max(1, Math.ceil(Math.hypot(dx, dy) / step));
      for (let k = 1; k <= count; k++) {
        const next = place(x0 + dx * k / count, y0 + dy * k / count);
        if ((last[1] === floor) === (next[1] === floor)) {      // ラスタの縁では、下の面まで縦に落ちる線を描かない
          from.push(last[0], last[1], last[2]);
          to.push(next[0], next[1], next[2]);
        }
        last = next;
      }
    }
  }
  return { aFrom: from, aTo: to };
}

/** 面の範囲の、表面の [最低, 最高] の標高。ラスタのない所が含まれるときは、下の面の高さ floor まで広げる */
function spanOf([outer], surface, floor) {
  const box = growBox(outer), [west, south, east, north] = box;
  const ranges = surface.rasters.map((raster) => raster.boundsWithin(box)).filter(Boolean);
  const probes = Array.from({ length: PROBES ** 2 }, (_, i) => [
    west + (east - west) * (i % PROBES) / (PROBES - 1), south + (north - south) * Math.floor(i / PROBES) / (PROBES - 1)]);
  const covered = ranges.length && [...outer, ...probes].every(([x, y]) => surface.heightAt(x, y) !== null);
  return [Math.min(covered ? Infinity : floor, ...ranges.map((r) => r[0])), Math.max(floor, ...ranges.map((r) => r[1]))];
}

/** 面の一覧 → 平らな三角形の集まり。span（面の輪 → [底, 上] の標高）があれば、上下のふたと側面のある柱（表が外側を向く） */
function fillGeometry(polygons, origin, span) {
  const position = [], ends = [], index = [];
  for (const rings of polygons) {
    // 外側の輪を反時計回り、穴を時計回りにそろえる。最後の点（始点と同じ）は除く
    const loops = rings.map((ring, i) => ((signedArea(ring) > 0) === (i === 0) ? ring : ring.toReversed()).slice(0, -1)
      .map(([x, y]) => new THREE.Vector2(x - origin.e, y - origin.n)));
    const start = position.length / 3, points = loops.flat(), count = points.length;
    const [bottom, top] = span?.(rings) ?? [0, 0];
    for (const [level, end] of span ? [[top, 1], [bottom, -1]] : [[0, 0]]) for (const p of points) { position.push(p.x, level, -p.y); ends.push(end); }
    for (const [a, b, c] of THREE.ShapeUtils.triangulateShape(loops[0], loops.slice(1))) {
      const p = points[a], q = points[b], r = points[c];
      const [i, j, k] = (q.x - p.x) * (r.y - p.y) - (r.x - p.x) * (q.y - p.y) > 0 ? [a, b, c] : [a, c, b];
      index.push(start + i, start + j, start + k);
      if (span) index.push(start + count + i, start + count + k, start + count + j);
    }
    if (!span) continue;
    let first = start;
    for (const loop of loops) {
      for (let i = 0; i < loop.length; i++) {
        const a = first + i, b = first + (i + 1) % loop.length;
        index.push(a + count, b + count, b, a + count, b, a);
      }
      first += loop.length;
    }
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(position, 3));
  geometry.setAttribute('aEnd', new THREE.Float32BufferAttribute(ends, 1));
  geometry.setIndex(index);
  return geometry;
}
