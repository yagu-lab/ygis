/** 印刷レイアウトの凡例：表示中のレイヤから、印と名前の行を作って並べる。色と印は、地図・レイヤパネルの凡例（js/ui/legend.js）と同じ決まりで決める */
import { num, unitAfter } from '../core/format.js';
import { boxesMeet, meetsBox } from '../core/geometry.js';
import { categoryLabel } from '../layers/categories.js';
import { colorsOf, hasFill, widthOf } from '../layers/vector-layer.js';
import { classLabels, decimalsOf, stopsOf } from '../map/color-ramps.js';
import { LINE, PX, svg, wrap, writing } from './svg.js';

const MARK = [2.4, 1.15];              // 印の幅と高さ（文字の大きさに対する割合）
const GAP = 0.8, INDENT = 0.5;         // 印と名前の間、レイヤの名前の下にぶら下がる行の字下げ
const RAMP_LINES = 3.6;                // 色の帯の高さ（行の高さの何倍か）
const BLOCK_GAP = 0.45;                // レイヤとレイヤの間
const THIN = 0.1;                      // 印のまわりの細い線 mm
let rampCount = 0;                     // 色の帯に付ける名前が、重ならないようにするための番号

/** 凡例に出せるレイヤ：地図に見えているもの（紙には描かない「水の流れ」は除く）。凡例の中での順（order）に並べる。order にないものは、レイヤパネルで1つ上にあるもののすぐ後ろに入れる */
export function layersFor(project, { order }) {
  const visible = project.layers.filter((layer) => layer.shown && layer.opacity > 0 && !['missing', 'flow', 'table'].includes(layer.type)), known = order.map((uid) => visible.find((layer) => layer.uid === uid)).filter(Boolean);
  if (!known.length) return visible;
  visible.forEach((layer, i) => { if (!known.includes(layer)) known.splice(i ? known.indexOf(visible[i - 1]) + 1 : 0, 0, layer); });
  return known;
}

/**
 * そのレイヤの、凡例での設定 { shown（凡例に出すか）, named（レイヤの名前を出すか）, name（代わりの名前。空なら、レイヤの名前）, only（マップフレームに映っているものだけを出すか） }
 * 背景図と写真は、色の意味がないので、初めは出さない
 */
export const rowOf = ({ rows }, { uid, type }) => ({ shown: !['tile', 'photo'].includes(type), named: true, name: '', only: false, ...rows[uid] });

/** 凡例に出すレイヤと、その項目 [{ layer, title（出す名前。出さないなら空）, items（出す項目の番号。分かれていないレイヤと、すべて出すときは null） }]。extent：マップフレームに映っている範囲（なければ null） */
export const legendLayers = (project, part, extent) => layersFor(project, part).flatMap((layer) => {
  const { shown, named, name, only } = rowOf(part, layer), items = shown && only && extent ? itemsWithin(layer, extent) : null;
  return !shown || items?.length === 0 ? [] : [{ layer, title: named ? name || layer.name : '', items: items === true ? null : items }];
});

/** 範囲 extent に映っている項目の番号の一覧（なければ空）。項目に分かれていないレイヤは、映っていれば true */
function itemsWithin(layer, extent) {
  const { type, style, geometry } = layer;
  if (type === 'tile') return true;
  if (type === 'photo') return boxesMeet(layer.extent, extent) || [];
  if (type === 'dem') return style.classed && style.mode !== 'shade' ? layer.classesWithin(extent, style.classes.limits) : !!layer.rangeWithin(extent) || [];
  const isSeen = ({ shape, box }) => shape && meetsBox(geometry, shape, box, extent), { categories } = layer;
  return categories ? categories.flatMap(({ features }, k) => (features.some(isSeen) ? [k] : [])) : layer.features.some(isSeen) || [];
}

/** 印を描く関数：(左, 上, 幅, 高さ) → 部品 */
const area = (fill, opacity, line, thickness) => (x, y, w, h) => {
  const edge = Math.min(thickness, h / 3);
  return svg('rect', { x: x + edge / 2, y: y + edge / 2, width: w - edge, height: h - edge, fill: fill ?? 'none', 'fill-opacity': opacity, stroke: edge ? line : null, 'stroke-width': edge });
};
const stroke = (color, thickness) => (x, y, w, h) => svg('line', { x1: x, y1: y + h / 2, x2: x + w, y2: y + h / 2, stroke: color, 'stroke-width': Math.min(thickness, h * 0.8) });
const dot = (size, fill, opacity, line, thickness) => (x, y, w, h) => {
  const across = Math.min(size, h), edge = Math.min(thickness, across / 3);
  return svg('circle', { cx: x + w / 2, cy: y + h / 2, r: (across - edge) / 2, fill: fill ?? 'none', 'fill-opacity': opacity, stroke: edge ? line : null, 'stroke-width': edge });
};
/** 色の帯。stops：[[位置, 色]…]（低い方から） */
const band = (stops, upward) => (x, y, w, h) => {
  const id = `ramp${++rampCount}`;
  return [svg('linearGradient', { id, x1: 0, x2: upward ? 0 : 1, y1: upward ? 1 : 0, y2: 0 }, stops.map(([place, color]) => svg('stop', { offset: place, 'stop-color': color }))), svg('rect', { x, y, width: w, height: h, fill: `url(#${id})`, stroke: '#555555', 'stroke-width': THIN })];
};
/** 写真・背景図の印：小さな絵 */
const picture = (x, y, w, h) => [svg('rect', { x: x + THIN / 2, y: y + THIN / 2, width: w - THIN, height: h - THIN, fill: '#eef3f6', stroke: '#777777', 'stroke-width': THIN }), svg('path', { d: `M${x + w * 0.08} ${y + h * 0.88}l${w * 0.27} ${-h * 0.6}l${w * 0.2} ${h * 0.36}l${w * 0.12} ${-h * 0.2}l${w * 0.25} ${h * 0.44}z`, fill: '#9db3a4' })];

function vectorMark(layer, category) {
  const { geometry, style } = layer, { line, fill } = colorsOf(layer, category), inside = hasFill(layer) ? fill : null, thickness = widthOf(layer, category) * PX;
  if (geometry === 'line') return stroke(line, thickness);
  return geometry === 'point' ? dot(style.size * PX, inside, style.fillOpacity, line, thickness) : area(inside, style.fillOpacity, line, thickness);
}

/** レイヤ1つ分の行 [{ text, mark（印を描く関数）, head（見出しか）, ramp: { mark, high, low } }] */
function rowsOf({ layer, title, items }) {
  const { type, style } = layer, head = title ? [{ text: title, head: true }] : [], chosen = (rows) => [...head, ...(items ? items.map((k) => rows[k]) : rows)];
  if (type === 'vector') {
    const { categories } = layer;
    return categories ? chosen(categories.map((category) => ({ text: categoryLabel(category), mark: vectorMark(layer, category) }))) : [{ text: title, mark: vectorMark(layer) }];
  }
  if (type !== 'dem') return [{ text: title, mark: picture }];
  if (style.mode === 'shade') return [{ text: title, mark: band([[0, '#444444'], [1, '#ffffff']], false) }];
  if (style.classed) {
    const labels = classLabels(style);
    return chosen(style.classes.colors.map((color, k) => ({ text: labels[k], mark: area(color, null, '#555555', THIN) })));
  }
  const amount = (value) => `${num(value, decimalsOf(style))}${unitAfter(style.unit)}`;
  return [...head, { ramp: { mark: band(stopsOf(style), true), high: amount(style.max), low: amount(style.min) } }];
}

/** 高さの合計が height 以下の列に、かたまりを前から詰める → 列の一覧 */
function pack(blocks, height) {
  const columns = [];
  let used = Infinity;
  for (const block of blocks) {
    if (used + block.height > height + 1e-6) { columns.push([]); used = 0; }
    columns.at(-1).push(block);
    used += block.height;
  }
  return columns;
}

/**
 * 凡例の中身を並べる → { height, nodes, isEmpty }
 * part：凡例のパーツ、layers：出すレイヤ（legendLayers の結果）、size：文字の大きさ mm、pad：枠と中身の間 mm
 */
export function legendBody(part, layers, size, pad) {
  const width = part.w, between = size * 1.2, columnWidth = Math.max(size, (width - pad * 2 - between * (part.columns - 1)) / part.columns);
  const [markWide, markTall] = MARK.map((share) => share * size), line = size * LINE, gap = size * BLOCK_GAP, nodes = [];
  let top = pad;
  if (part.title) {
    const heading = size * 1.25;
    for (const text of wrap(part.title, heading, true, width - pad * 2)) {
      nodes.push(writing(text, pad, top + heading * LINE / 2, heading, { bold: true }));
      top += heading * LINE;
    }
    top += size * 0.25;
  }

  // 見出しは、すぐ下の行と離れないように、ひとまとまりにする
  const blocks = [];
  for (const each of layers) {
    const rows = rowsOf(each), under = !!rows[0]?.head;
    let head = null;
    rows.forEach((row, i) => {
      const left = under && !row.head ? size * INDENT : 0, start = left + (row.head ? 0 : markWide + size * GAP);
      const lines = row.ramp ? [] : wrap(row.text, size, false, columnWidth - start), height = row.ramp ? line * RAMP_LINES : line * lines.length;
      const made = { ...row, left, start, lines, height };
      if (row.head) head = made; else {
        blocks.push({ rows: head ? [head, made] : [made], height: height + (head?.height ?? 0), opens: i === (under ? 1 : 0) });
        head = null;
      }
    });
  }
  if (!blocks.length) return { height: top + (part.title ? 0 : line) + pad, nodes, isEmpty: true };

  // 列の高さがそろうように、いちばん低く収まる高さを探す（opens：レイヤの始まりなので、前との間を空ける）
  blocks.forEach((block, i) => { if (i && block.opens) block.height += gap; });
  const total = blocks.reduce((sum, { height }) => sum + height, 0), needs = (height) => pack(blocks, height).length;
  let low = Math.max(total / part.columns, ...blocks.map(({ height }) => height)), high = total;
  for (let i = 0; i < 12 && part.columns > 1; i++) { const middle = (low + high) / 2; if (needs(middle) <= part.columns) high = middle; else low = middle; }
  const columns = pack(blocks, part.columns > 1 ? high : total);

  let deepest = top;
  columns.forEach((column, k) => {
    const x = pad + k * (columnWidth + between);
    let y = top;
    column.forEach((block, i) => {
      if (i && block.opens) y += gap;
      for (const { left, start, lines, height, mark, ramp } of block.rows) {
        if (mark) nodes.push(mark(x + left, y + (line - markTall) / 2, markWide, markTall));
        if (ramp) {
          const tall = height - line * 0.6, from = y + line * 0.3;
          nodes.push(ramp.mark(x + left, from, markWide * 0.7, tall), writing(ramp.high, x + left + markWide * 0.7 + size * GAP, from + size * 0.4, size), writing(ramp.low, x + left + markWide * 0.7 + size * GAP, from + tall - size * 0.4, size));
        }
        lines.forEach((text, n) => nodes.push(writing(text, x + start, y + line * (n + 0.5), size)));
        y += height;
      }
    });
    deepest = Math.max(deepest, y);
  });
  return { height: deepest + pad, nodes, isEmpty: false };
}
