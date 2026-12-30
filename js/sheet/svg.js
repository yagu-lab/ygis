/** 印刷レイアウトの絵を作る小さな関数：SVG の部品と、文字の幅の計算・折り返し。長さは mm */
const NS = 'http://www.w3.org/2000/svg';
const POINT = 25.4 / 72;               // 1pt の長さ mm
export const PX = 25.4 / 96;           // 画面の 1px の、紙の上での長さ mm
export const LINE = 1.4;               // 行の高さ（文字の大きさに対する割合）
const RISE = 0.35;                     // 行の真ん中から、文字の下の線（ベースライン）までの長さ（文字の大きさに対する割合）
const FINE = 20;                       // 小さな文字が、ブラウザの「最小の文字の大きさ」に引っ掛からないよう、大きく書いて縮める倍率
const SAMPLE = 100;                    // 文字の幅を測るときの大きさ px
const FONT = getComputedStyle(document.body).fontFamily;
const NOT_FIRST = /^[、。，．・：；！？）」』】〕｝々ー…%％,.)\]}]/;       // 行の始めに置かない文字

const pen = document.createElement('canvas').getContext('2d');
const real = (value) => (typeof value === 'number' ? +value.toFixed(4) : value);

/** SVG の部品。null の属性は付けない */
export function svg(tag, attributes = {}, ...children) {
  const node = document.createElementNS(NS, tag);
  for (const [name, value] of Object.entries(attributes)) if (value !== null && value !== undefined) node.setAttribute(name, real(value));
  node.append(...children.flat(Infinity).filter(Boolean));
  return node;
}
/** 紙（または、その一部）を入れる枠 */
export const canvasOf = (width, height, ...children) => svg('svg', { viewBox: `0 0 ${real(width)} ${real(height)}`, 'font-family': FONT }, ...children);

export const mm = (points) => points * POINT;

/** 文字の幅。size：大きさ mm */
export function widthOf(text, size, bold = false) {
  pen.font = `${bold ? 'bold ' : ''}${SAMPLE}px ${FONT}`;
  return pen.measureText(text).width * size / SAMPLE;
}

/** 1行の文字。y：行の上下の真ん中 */
export const writing = (text, x, y, size, { bold = false, align = 'left', color = '#000000', opacity = null } = {}) => svg('text', {
  transform: `translate(${real(x)} ${real(y + size * RISE)}) scale(${1 / FINE})`, 'font-size': size * FINE, 'font-weight': bold ? 'bold' : null, 'text-anchor': { left: null, center: 'middle', right: 'end' }[align], fill: color, 'fill-opacity': opacity, style: 'white-space: pre',
}, document.createTextNode(text));

/**
 * 縁取り（ハロー）の絵：nodes と同じ形を、外側へ width mm だけ太らせて、1色で塗ったもの。元の絵の、すぐ後ろに敷く。
 * 行ごとに文字と縁取りを組にすると、下の行の縁取りが上の行の文字に掛かるので、縁取りだけを、まとめて作る。scale：nodes の中の長さ1が、紙の上の何 mm か
 */
export const haloOf = (nodes, color, width, scale = 1) => nodes.map((node) => {
  const own = Array.from(node.transform.baseVal, ({ matrix: { a, b } }) => Math.hypot(a, b)).reduce((product, each) => product * each, scale), copy = node.cloneNode(node.tagName === 'text');
  if (node.tagName === 'g') { copy.append(...haloOf([...node.children], color, width, own)); return copy; }
  const look = { fill: node.getAttribute('fill') === 'none' ? 'none' : color, stroke: color, 'stroke-width': real(+node.getAttribute('stroke-width') + width * 2 / own), 'stroke-linejoin': 'round', 'stroke-linecap': 'round' };
  for (const [name, value] of Object.entries(look)) copy.setAttribute(name, value);
  return copy;
});

/** 幅 width に収まるように折り返した行。英数字の続きは、途中で切らない */
export function wrap(text, size, bold, width) {
  return text.split('\n').flatMap((line) => {
    const rows = [''];
    for (const word of line.match(/[\w.,'’&/+-]+|[^]/gu) ?? []) {
      const joined = rows.at(-1) + word;
      if (!rows.at(-1) || NOT_FIRST.test(word) || widthOf(joined, size, bold) <= width) { rows[rows.length - 1] = joined; continue; }
      if (word.trim()) rows.push(word);
    }
    return rows;
  });
}

/** 大きさ size から始めて、fits(大きさ) になるまで小さくした大きさ */
export function shrink(size, fits) {
  if (fits(size)) return size;
  let low = size * 0.2, high = size;
  for (let i = 0; i < 9; i++) {
    const middle = (low + high) / 2;
    if (fits(middle)) low = middle; else high = middle;
  }
  return low;
}
