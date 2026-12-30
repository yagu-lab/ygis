/**
 * ラベル：点・線・面の属性の文字を、地図の上に重ねて書く（レイヤの style.labels などで決まる）。
 *  上のレイヤのラベルから順に置き、前に置いたものと重なるラベルは省く。3D では、山のかげになる所のラベルも省く。
 *  置く所を決める（arrange）のと、書く（write）のは分けてある。紙に出す地図（paper.js）でも、同じものを使う。
 */
import { clamp } from '../core/format.js';
import { crossings, growBox, insidePolygon, signedArea } from '../core/geometry.js';
import { heightsOf, labelText } from '../layers/vector-layer.js';
import { h } from '../ui/dom.js';
import { showValue } from '../ui/field-input.js';

const CELL = 6;                        // 重なりを調べる升目の大きさ px
const GAP = 3;                         // ラベルのまわりに空けておく幅 px
const LIMIT = 800;                     // 一度に書くラベルの数の上限
const ALONG = [0.5, 0.25, 0.75, 0.125, 0.875, 0.375, 0.625];      // 線のラベルを置く所の候補（線の長さに対する割合。前のものほど優先）
const ACROSS = [0.5, 0.34, 0.66, 0.18, 0.82];                      // 面のラベルを、重心に置けないときに置く高さの候補（面の下から上までの割合）
const SIGHT_STEPS = 24;                // 3D で、カメラから見えるかを調べる点の数
const FONT = getComputedStyle(document.body).fontFamily;

/** 線の上の、長さの割合 ratios の所の点 */
function alongLine(line, ratios) {
  const reach = [0];
  for (let i = 1; i < line.length; i++) reach.push(reach[i - 1] + Math.hypot(line[i][0] - line[i - 1][0], line[i][1] - line[i - 1][1]));
  return ratios.map((ratio) => {
    const goal = reach.at(-1) * ratio, i = Math.max(1, reach.findIndex((length) => length >= goal)), length = reach[i] - reach[i - 1], t = length ? (goal - reach[i - 1]) / length : 0;
    return [0, 1].map((k) => line[i - 1][k] + ((line[i] ?? line[i - 1])[k] - line[i - 1][k]) * t);
  });
}

/** 面の中の、ラベルを置く点の候補：重心（外に出る形なら、その高さで一番広い所）と、面を横に切った、ほかの高さで一番広い所。前のものほど優先 */
function insidePoints(polygon) {
  const [ring] = polygon, [x0, y0] = ring[0], area = signedArea(ring);
  let x = 0, y = 0;
  for (let i = 0; i < ring.length - 1; i++) {
    const [ax, ay, bx, by] = [ring[i][0] - x0, ring[i][1] - y0, ring[i + 1][0] - x0, ring[i + 1][1] - y0], cross = ax * by - bx * ay;
    x += (ax + bx) * cross;
    y += (ay + by) * cross;
  }
  const center = area ? [x0 + x / (6 * area), y0 + y / (6 * area)] : [x0, y0];
  /** 高さ level で面を横切る、一番長い区間の真ん中（横切らなければ、なし） */
  const middleAt = (level) => {
    const xs = crossings(polygon, level);
    let best = null;
    for (let i = 0; i + 1 < xs.length; i += 2) if (!best || xs[i + 1] - xs[i] > best[1] - best[0]) best = [xs[i], xs[i + 1]];
    return best ? [[(best[0] + best[1]) / 2, level]] : [];
  };
  const [, south, , north] = growBox(ring), main = insidePolygon(center, polygon) ? [center] : middleAt(center[1]);
  return [...(main.length ? main : [center]), ...ACROSS.flatMap((ratio) => middleAt(south + (north - south) * ratio))];
}

const lengthOf = (line) => line.reduce((sum, [x, y], i) => (i ? sum + Math.hypot(x - line[i - 1][0], y - line[i - 1][1]) : 0), 0);
/** 縁取り（ハロー）の付いた文字を書く用意。halo：{ color, width（文字の外側へ、はみ出す長さ） }（null なら、縁取りなし） */
export function dressPen(pen, { size, color, opacity = 1, halo = { color: 'rgb(255 255 255 / .92)', width: Math.max(1.5, size / 8) } }) {
  Object.assign(pen, { font: `${size}px ${FONT}`, fillStyle: color, strokeStyle: halo?.color ?? 'transparent', lineWidth: (halo?.width ?? 1) * 2, lineJoin: 'round', textBaseline: 'middle', globalAlpha: opacity });
}
/** レイヤのラベルの書き方 */
const lookOf = ({ style: { labelSize, labelColor, labelHalo, labelHaloColor, labelHaloWidth }, opacity }) => ({ size: labelSize, color: labelColor, opacity, halo: labelHalo ? { color: labelHaloColor, width: labelHaloWidth } : null });
/** 文字を書く。x：左端、y：上下の真ん中 */
export function writeText(pen, text, x, y) {
  pen.strokeText(text, x, y);
  pen.fillText(text, x, y);
}

const longest = (list, size) => list.reduce((best, item) => (size(item) > size(best) ? item : best));
const PLACES = {
  point: (shape) => shape.slice(0, 1),
  line: (shape) => alongLine(longest(shape, lengthOf), ALONG),
  polygon: (shape) => insidePoints(longest(shape, ([ring]) => Math.abs(signedArea(ring)))),
};

export class Labels {
  #places = new WeakMap();             // 図形 → ラベルを置く所の候補
  #blank = true;
  #pinned = null;                      // 画面にだけ出す、レイヤでないものの文字（vector のレイヤと同じ形）

  constructor(view, project) {
    Object.assign(this, { view, project, canvas: h('canvas.labels') });
    view.canvas.after(this.canvas);
    this.pen = this.canvas.getContext('2d');
    view.on('view', () => this.#draw());
    project.on('data', () => view.requestRender());
  }

  #placesOf(geometry, shape) {
    if (!this.#places.has(shape)) this.#places.set(shape, PLACES[geometry](shape));
    return this.#places.get(shape);
  }

  /** 道具が一時的に描いているもの（レイヤと同じ形）の文字を、どのレイヤのラベルよりも先に置く。紙には出ない。null でやめる */
  pin(layer) {
    this.#pinned = layer;
    this.view.requestRender();
  }

  #draw() {
    const { pen, canvas, view } = this, { rig, rig: { width, height } } = view, ratio = devicePixelRatio;
    const texts = this.arrange({ width, height, seen: view.viewExtent(), toScreen: (place) => rig.toScreen(place), limit: LIMIT, pinned: this.#pinned });
    if (!texts.length && this.#blank) return;
    const [wide, tall] = [Math.round(width * ratio), Math.round(height * ratio)];
    if (canvas.width !== wide || canvas.height !== tall) Object.assign(canvas, { width: wide, height: tall });
    pen.setTransform(ratio, 0, 0, ratio, 0, 0);
    pen.clearRect(0, 0, width, height);
    this.write(pen, texts);
    this.#blank = !texts.length;
  }

  /** arrange で決めた文字を書く */
  write(pen, texts) {
    for (const [i, { layer, text, x, y }] of texts.entries()) {
      if (layer !== texts[i - 1]?.layer) dressPen(pen, lookOf(layer));
      writeText(pen, text, x, y);
    }
    pen.globalAlpha = 1;
  }

  /**
   * 書く文字と、その場所を決める → [{ layer, text, x（左端）, y（上下の真ん中）, box: [左, 上, 右, 下]（まわりのすき間込み） }]
   * width・height：書く広さ px、seen：そこに見えている範囲 [西, 南, 東, 北]（3D では null）、toScreen(地点) → { px, py }（見えない所は null）、
   * limit：数の上限、filled：ラベルを置かない所 [[左, 上, 右, 下]…]、whole：端で切れるラベルは置かない、pinned：先に置く、レイヤでないもの
   */
  arrange({ width, height, seen, toScreen, limit = Infinity, filled = [], whole = false, pinned = null }) {
    const { project, pen, view: { rig } } = this, texts = [];
    const layers = [...(pinned ? [pinned] : []), ...project.layers].filter((l) => l.type === 'vector' && l.shown && l.opacity > 0 && l.style.labels && l.fields.length);
    if (!layers.length) return texts;
    const columns = Math.ceil(width / CELL), taken = new Uint8Array(columns * Math.ceil(height / CELL));
    /** 四角い場所が空いていれば、使ったことにする → 空いていたか */
    const reserve = (x, y, w, tallness) => {
      if (x + w < 0 || y + tallness < 0 || x > width || y > height) return false;
      const x0 = Math.floor(clamp(x, 0, width - 1) / CELL), x1 = Math.floor(clamp(x + w, 0, width - 1) / CELL), y0 = Math.floor(clamp(y, 0, height - 1) / CELL), y1 = Math.floor(clamp(y + tallness, 0, height - 1) / CELL);
      for (let row = y0; row <= y1; row++) for (let k = x0; k <= x1; k++) if (taken[row * columns + k]) return false;
      for (let row = y0; row <= y1; row++) taken.fill(1, row * columns + x0, row * columns + x1 + 1);
      return true;
    };
    filled.forEach(([x, y, right, bottom]) => reserve(x, y, right - x, bottom - y));

    for (const layer of layers) {
      const { style, geometry, fields } = layer, column = Math.max(0, fields.findIndex(({ name }) => name === style.labelField)), size = style.labelSize;
      const heights = seen ? null : heightsOf(layer), gap = Math.max(GAP, style.labelHalo ? style.labelHaloWidth : 0);         // 太い縁取りが、となりのラベルや点に掛からないように
      dressPen(pen, lookOf(layer));
      for (const feature of layer.features) {
        const { shape, box, values } = feature;
        if (texts.length >= limit) return texts;
        const text = labelText(style, values[column], showValue(values[column]));
        if (!text || !shape || (seen && (box[0] > seen[2] || box[2] < seen[0] || box[1] > seen[3] || box[3] < seen[1]))) continue;
        let measured = 0;
        for (const [e, n] of this.#placesOf(geometry, shape)) {
          const place = { e, n, z: seen ? 0 : heights?.(feature) ?? project.footing.heightAt(e, n) ?? rig.origin.z }, at = toScreen(place);
          if (!at || at.px < 0 || at.py < 0 || at.px > width || at.py > height) continue;
          measured ||= pen.measureText(text).width;
          const x = geometry === 'point' ? at.px + style.size / 2 + gap : at.px - measured / 2;       // 点のラベルは、点の右に置く
          if (!seen && !this.#inSight(place)) continue;
          const [left, top, wide, tall] = [x - gap, at.py - size * 0.6 - gap, measured + gap * 2, size * 1.2 + gap * 2];
          if (whole && (left < 0 || top < 0 || left + wide > width || top + tall > height)) continue;
          if (!reserve(left, top, wide, tall)) continue;
          texts.push({ layer, text, x, y: at.py, box: [left, top, left + wide, top + tall] });
          break;
        }
      }
    }
    return texts;
  }

  /** 3D で、その地点がカメラから見えるか（間に、地面が割り込んでいないか） */
  #inSight(place) {
    const { project, view: { rig } } = this, eye = rig.eye(), to = rig.toLocal(place);
    for (let i = 1; i < SIGHT_STEPS; i++) {
      const p = eye.clone().lerp(to, i / SIGHT_STEPS), z = project.footing.heightAt(rig.origin.e + p.x, rig.origin.n - p.z);
      if (z !== null && rig.levelOf(z) > p.y) return false;
    }
    return true;
  }
}
