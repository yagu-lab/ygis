/**
 * 印刷レイアウトのパーツの絵（SVG）。画面・印刷・書き出しの、どれにも同じものを使う。マップフレームの中の地図は、別に描く（js/map/paper.js）。
 *  drawPart(part, scene) → { height（中身に合わせた高さ mm）, ink（中身の絵）, size（実際に使った文字の大きさ pt。文字のあるものだけ） }
 *  scene = { project, sheet, drafting（編集中の画面か。まだ空のパーツに、灰色の案内を出す） }
 *  背景（groundOf）と枠線（frameOf）は、どのパーツでも同じ形なので、中身とは分けてある。重ねる順は、背景・中身（地図）・枠線。
 *  ハロー（縁取り）は、中身の絵の一番後ろに入れる。凡例では、色の見本の形が変わらないように、文字だけに付ける。
 */
import { num } from '../core/format.js';
import { legendBody, legendLayers } from './legend.js';
import { extentOf } from './sheet.js';
import { haloOf, LINE, mm, shrink, svg, widthOf, wrap, writing } from './svg.js';

const BORDER = 0.5;                    // 図枠の太さ mm
const GUIDE = '#8b9592';               // 案内の文字の色
const INK = '#111111';

/** 背景と、枠線。線は、パーツの端を真ん中にして引く */
export const groundOf = ({ w, ground, fill, fillOpacity }, h) => (ground ? svg('rect', { width: w, height: h, fill, 'fill-opacity': fillOpacity }) : null);
export const frameOf = ({ w, frame, line, thickness }, h) => (frame ? svg('rect', { width: w, height: h, fill: 'none', stroke: line, 'stroke-width': thickness }) : null);
/** 枠と中身の間 mm（枠も背景もないときは、空けない） */
const padOf = ({ frame, ground, pad }) => (frame || ground ? pad : 0);

/** 図枠（余白の位置に引く、外枠の線）。印刷しないなら null */
export const borderOf = ({ size: [w, h], margin, border }) => (border ? { x: margin, y: margin, w: w - margin * 2, h: h - margin * 2, frame: true, line: INK, thickness: BORDER } : null);
/** 用紙の上の (x, y) に置いた絵 */
export const placed = ({ x, y }, ...nodes) => svg('g', { transform: `translate(${x} ${y})` }, nodes);

// ---- 文字 ----

/** 文字の枠。高さは、文字に合わせて決まる */
function textBox(part, text, hint) {
  const { w, bold = false, align, color = INK } = part, pad = Math.min(padOf(part), w / 3), size = mm(part.size), rows = wrap(text || hint, size, bold, w - pad * 2), left = { left: pad, center: w / 2, right: w - pad }[align];
  return { height: rows.length * size * LINE + pad * 2, ink: rows.map((row, i) => writing(row, left, pad + size * LINE * (i + 0.5), size, { bold, align, color: text ? color : GUIDE })) };
}

/** 出典情報の文字：自分で書いた文か、自動で作った文 */
export function creditText({ own, text, sources, crs, date, note }, project) {
  const now = new Date();
  return own ? text : [
    ...(sources ? project.credits.map((credit) => `出典：${credit}`) : []),
    crs && project.crs && `座標系：${project.crs.name}`,
    date && `作成日：${now.getFullYear()}年${now.getMonth() + 1}月${now.getDate()}日`,
    note.trim(),
  ].filter(Boolean).join('\n');
}

// ---- 方位記号 ----

/** 幅 100・高さ 122 の中に描いた、北矢印。真上が北 */
const NORTHS = {
  arrow: () => [svg('path', { d: 'M50 30 78 118 50 98z', fill: INK }), svg('path', { d: 'M50 30 22 118 50 98z', fill: '#ffffff', stroke: INK, 'stroke-width': 2.5, 'stroke-linejoin': 'round' }), svg('path', { d: 'M50 30 78 118 50 98z', fill: 'none', stroke: INK, 'stroke-width': 2.5, 'stroke-linejoin': 'round' }), letterN(50, 13, 26)],
  line: () => [svg('path', { d: 'M50 120V32', stroke: INK, 'stroke-width': 4, fill: 'none' }), svg('path', { d: 'M50 26 64 58 50 50 36 58z', fill: INK }), svg('path', { d: 'M32 92H68', stroke: INK, 'stroke-width': 3, fill: 'none' }), letterN(50, 12, 24)],
  compass: () => [svg('circle', { cx: 50, cy: 74, r: 44, fill: '#ffffff', stroke: INK, 'stroke-width': 3 }), svg('path', { d: 'M50 34 63 74H37z', fill: '#c8382c' }), svg('path', { d: 'M50 114 63 74H37z', fill: '#9aa3a0' }), svg('circle', { cx: 50, cy: 74, r: 4, fill: '#ffffff', stroke: INK, 'stroke-width': 1.5 }), letterN(50, 14, 26)],
  star: () => [...[0, 90, 180, 270].map((turn) => svg('g', { transform: `rotate(${turn} 50 74)` }, svg('path', { d: 'M50 28 60 64 50 74z', fill: '#ffffff', stroke: INK, 'stroke-width': 1.8, 'stroke-linejoin': 'round' }), svg('path', { d: 'M50 28 40 64 50 74z', fill: INK, stroke: INK, 'stroke-width': 1.8, 'stroke-linejoin': 'round' }))), letterN(50, 12, 24)],
};
export const NORTH_DESIGNS = [['arrow', '矢印'], ['line', '細い矢印'], ['compass', 'コンパス'], ['star', '十字の星']];
const NORTH_BOX = [100, 122];

function letterN(x, y, size) { return svg('path', { d: `M${x - size * 0.34} ${y + size / 2}V${y - size / 2}L${x + size * 0.34} ${y + size / 2}V${y - size / 2}`, fill: 'none', stroke: INK, 'stroke-width': size * 0.15, 'stroke-linejoin': 'miter' }); }

/** 方位記号の絵。w×h に収まる大きさで、真ん中に置く */
export function northMark(design, w, h) {
  const zoom = Math.min(w / NORTH_BOX[0], h / NORTH_BOX[1]);
  return svg('g', { transform: `translate(${(w - NORTH_BOX[0] * zoom) / 2} ${(h - NORTH_BOX[1] * zoom) / 2}) scale(${zoom})` }, (NORTHS[design] ?? NORTHS.arrow)());
}

// ---- 縮尺記号 ----

const BAR_STEPS = [5, 2.5, 2, 1];      // 1目盛りの長さの候補（先頭の数字。大きい順）
export const BAR_LOOKS = [['band', '白黒の帯'], ['ticks', '目盛りの線']];

/** 縮尺記号：count 個の目盛りが幅に収まる、一番長い切りのよい目盛りにする。数字は、重ならないように間を抜く */
function scaleBar(part, scale) {
  const { w, unit, count, look } = part, size = mm(part.size), pad = Math.min(size * 0.4, w / 6), end = widthOf('0', size) / 2, ink = [], name = ` ${unit}`, per = unit === 'km' ? 1000 : 1;
  let top = pad;
  if (part.ratio) { ink.push(writing(part.caption, w / 2, top + size * LINE / 2, size, { align: 'center' })); top += size * LINE + size * 0.1; }
  /** 1目盛りが meters のときの、数字の文字と、右端に要る幅 */
  const valueAt = (meters, k) => String(+(meters * k / per).toPrecision(6)), tail = (meters) => widthOf(valueAt(meters, count), size) / 2 + widthOf(name, size);
  const long = (meters) => meters * count / scale * 1000, fits = (meters) => long(meters) + end + tail(meters) <= w - pad * 2, most = (w - pad * 2) * scale / 1000 / count, power = Math.floor(Math.log10(most));
  const step = [power, power - 1].flatMap((exponent) => BAR_STEPS.map((digit) => digit * 10 ** exponent)).find(fits);
  if (step) {
    const length = long(step), left = (w - length - end - tail(step)) / 2 + end, each = length / count, tall = size * 0.42, line = top + size * LINE;
    const widest = Math.max(...Array.from({ length: count + 1 }, (_, k) => widthOf(valueAt(step, k), size))) + size * 0.4, every = Array.from({ length: count }, (_, i) => i + 1).find((skip) => count % skip === 0 && skip * each >= widest) ?? count;
    for (let k = 0; k <= count; k++) {
      const x = left + each * k;
      if (k % every === 0) ink.push(writing(valueAt(step, k), x, top + size * LINE / 2, size, { align: 'center' }));
      if (k === count) { ink.push(writing(name, x + widthOf(valueAt(step, k), size) / 2, top + size * LINE / 2, size)); continue; }
      if (look === 'ticks') ink.push(svg('path', { d: `M${x} ${line + tall * 0.3}V${line + tall}H${x + each}V${line + tall * 0.3}`, fill: 'none', stroke: INK, 'stroke-width': size * 0.07 }));
      else ink.push(svg('rect', { x, y: line, width: each, height: tall, fill: k % 2 ? '#ffffff' : INK, stroke: INK, 'stroke-width': size * 0.05 }));
    }
    top = line + tall;
  }
  return { height: top + pad, ink };
}

// ---- まとめ ----

const asDrawn = ({ h }) => ({ height: h, ink: [] });
const DRAWINGS = {
  map: asDrawn,
  polygon: asDrawn,
  text: (part, { drafting }) => textBox(part, part.text, drafting ? 'ダブルクリックで文字を入力' : ''),
  credit: (part, { project, drafting }) => textBox(part, creditText(part, project), drafting ? '（出典なし）' : ''),
  legend: (part, { project, sheet, drafting }) => {
    const pad = padOf(part), target = sheet.targetOf(part), layers = legendLayers(project, part, target && extentOf(target)), most = sheet.size[1] - sheet.margin * 2, wanted = mm(part.size);
    const size = shrink(wanted, (each) => legendBody(part, layers, each, pad).height <= most), { height, nodes, isEmpty } = legendBody(part, layers, size, pad);
    return { height, size: size / mm(1), ink: [nodes, isEmpty && drafting && writing('（レイヤなし）', part.w / 2, height - pad - size * LINE / 2, size, { align: 'center', color: GUIDE })] };
  },
  north: (part) => ({ height: part.h, ink: [northMark(part.design, part.w, part.h)] }),
  scalebar: (part, { sheet }) => {
    const scale = sheet.targetOf(part)?.scale;
    return scale ? scaleBar({ ...part, caption: `縮尺 1:${num(scale)}` }, scale) : asDrawn(part);
  },
};
export function drawPart(part, scene) {
  const { ink, ...rest } = DRAWINGS[part.type](part, scene), { type, halo, haloColor, haloWidth } = part, nodes = ink.flat(Infinity).filter(Boolean);
  const edged = halo ? haloOf(type === 'legend' ? nodes.filter(({ tagName }) => tagName === 'text') : nodes, haloColor, haloWidth) : [];
  return { size: part.size, ...rest, ink: [...edged, ...nodes] };
}
