/**
 * 印刷レイアウトの書き出し：印刷（ブラウザの印刷の画面）と、PDF・JPEG・PNG のファイル。
 *  マップフレームの中の地図は、紙の細かさで描いた画像。ほかのパーツは、印刷では線と文字のまま、画像と PDF では、それぞれに合う形にする。
 */
import { bytes } from '../core/format.js';
import { Problem } from '../core/problem.js';
import { chooseTarget, savedName, saving, writeTarget } from '../io/save-file.js';
import { sheetPdf } from '../io/sheet-pdf.js';
import { crc32 } from '../io/zip.js';
import { DPI, drawMap, jpegOf, sheetOf } from '../map/paper.js';
import { borderOf, drawPart, frameOf, groundOf, placed } from '../sheet/draw.js';
import { extentOf } from '../sheet/sheet.js';
import { canvasOf } from '../sheet/svg.js';
import { h } from '../ui/dom.js';
import { askLayoutExport } from '../ui/export-dialog.js';
import { notify } from '../ui/messages.js';
import { warnOfTiles } from './export-geopdf.js';

const INCH = 25.4;                     // mm
const PAD = 2;                         // 「グラフィックス範囲でクリップ」で、パーツのまわりに空ける幅 mm
const FINER = 2, MOST_DOTS = 16e6;     // PDF の文字や記号は、地図の何倍の細かさにするか。その点の数の上限
const BLEED = 3;                       // PDF の文字や記号の絵に、まわりに付けておく幅 mm（パーツから少しはみ出した文字やハローが、切れないように）
const PNG_HEAD = 33;                   // PNG の印と、最初の見出し（IHDR）の長さ。細かさ（pHYs）は、この後ろに入れる
const FORMATS = { pdf: ['PDF', '.pdf'], jpg: ['JPEG 画像', '.jpg'], png: ['PNG 画像', '.png'] };

/** 題（ファイル名の候補にもなる）：レイアウトに付けた名前。付けていなければ、一番大きな文字のテキスト、それもなければ、プロジェクトの名前 */
const titleOf = ({ book, sheet, session }) => book.title || sheet.title || session.name;

/** 書き出している間は、画面の下絵を休ませる。failure：うまくいかなかったときの見出し */
async function exporting(app, failure, work) {
  app.paper.activate(false);
  app.paper.rest(true);
  try {
    await app.begin(failure, work, true);
  } finally {
    app.paper.rest(false);
  }
}

/** マップフレームの地図を、紙の細かさで描く関数を作る：(パーツ) → { canvas, w, h（紙の上の大きさ mm） }（地図がまだなければ null） */
function mapPainter({ sheet, view, labels, project }, dpi, { onProgress, signal }) {
  const { length } = sheet.maps;
  let done = 0, warned = false;
  return async (part) => {
    const extent = extentOf(part), before = done++;
    if (!extent) return null;
    const { canvas, missing } = await drawMap({ view, labels, project }, sheetOf(extent, part.scale, dpi), { onProgress: (text, share) => onProgress(text, (before + share) / length), signal });
    if (missing && !warned) warnOfTiles();
    warned ||= missing;
    return { canvas, w: canvas.width / dpi * INCH, h: canvas.height / dpi * INCH };
  };
}

/** 用紙の中身を、奥から順に、絵 { art: SVG } と、マップフレーム { map: パーツ } に分ける。area：書き出す範囲、border：図枠（なければ null） */
function stackOf({ sheet, project }, area, border) {
  const scene = { project, sheet, drafting: false }, stack = [];
  let nodes = border ? [placed(border, frameOf(border, border.h))] : [];
  const close = () => { if (nodes.length) stack.push({ art: canvasOf(area.w, area.h, placed({ x: -area.x, y: -area.y }, nodes)) }); nodes = []; };
  for (const part of sheet.parts) {
    if (part.type === 'map') { close(); stack.push({ map: part }); }
    const { height, ink } = drawPart(part, scene);
    nodes.push(placed(part, groundOf(part, height), ink, frameOf(part, height)));
  }
  close();
  return stack;
}

// ---- 印刷 ----

/** 用紙を、同じページの中に見えないように組み立てて、ブラウザの印刷の画面を開く */
export async function printPaper(app) {
  const { sheet } = app, [w, tall] = sheet.size, addresses = [];
  let page = null;
  await exporting(app, '印刷の用意ができませんでした', async (progress) => {
    const paint = mapPainter(app, DPI, progress), layers = [];
    for (const { art, map } of stackOf(app, { x: 0, y: 0, w, h: tall }, borderOf(sheet))) {
      if (art) { layers.push(art); continue; }
      const picture = await paint(map);
      if (!picture) continue;
      addresses.push(URL.createObjectURL(await jpegOf(picture.canvas)));
      const image = h('img', { src: addresses.at(-1), alt: '', style: `left: ${map.x}mm; top: ${map.y}mm; width: ${picture.w}mm; height: ${picture.h}mm` });
      await image.decode();
      layers.push(image);
    }
    page = h('div', { id: 'printSheet', style: `width: ${w}mm; height: ${tall}mm` }, layers);
  });
  const release = () => addresses.forEach((address) => URL.revokeObjectURL(address));
  if (page) openPrint(page, `${w}mm ${tall}mm`, titleOf(app), release); else release();
}

/** page：用紙、size：用紙の大きさ、title：題（PDF のファイル名の候補になる）、onDone()：印刷の画面を閉じたとき */
function openPrint(page, size, title, onDone) {
  const rule = h('style', {}, `@page { size: ${size}; margin: 0; }`), before = document.title;
  document.head.append(rule);
  document.body.append(page);
  document.body.classList.add('printing');
  document.title = title;
  window.addEventListener('afterprint', () => {
    document.title = before;
    document.body.classList.remove('printing');
    page.remove();
    rule.remove();
    onDone();
  }, { once: true });
  window.print();
}

// ---- ファイルに書き出す ----

/** SVG を、幅 width・高さ height 点の絵にする */
async function painted(art, width, height) {
  art.setAttribute('width', width);
  art.setAttribute('height', height);
  const address = URL.createObjectURL(new Blob([new XMLSerializer().serializeToString(art)], { type: 'image/svg+xml' })), image = new Image();
  try {
    image.src = address;
    await image.decode();
    return image;
  } finally {
    URL.revokeObjectURL(address);
  }
}

/** 範囲 area を、1枚の canvas に描く */
async function pictureOf(app, area, border, dpi, progress) {
  const dots = dpi / INCH, [width, height] = [area.w, area.h].map((length) => Math.round(length * dots)), canvas = h('canvas', { width, height }), pen = canvas.getContext('2d'), paint = mapPainter(app, dpi, progress);
  pen.fillStyle = '#ffffff';
  pen.fillRect(0, 0, width, height);
  for (const { art, map } of stackOf(app, area, border)) {
    if (art) { pen.drawImage(await painted(art, width, height), 0, 0, width, height); continue; }
    const picture = await paint(map);
    if (picture) pen.drawImage(picture.canvas, Math.round((map.x - area.x) * dots), Math.round((map.y - area.y) * dots));      // 1点もずらさずに置く（にじまないように）
  }
  return canvas;
}

/** 範囲 area を、PDF にする */
async function pdfOf(app, area, border, dpi, title, progress) {
  const { sheet, project } = app, scene = { project, sheet, drafting: false }, paint = mapPainter(app, dpi, progress), items = [];
  const frame = ({ x, y, w }, tall, { frame: on, line, thickness }) => { if (on) items.push({ x, y, w, h: tall, line, thickness }); };
  if (border) frame(border, border.h, border);
  for (const part of sheet.parts) {
    const { x, y, w, ground, fill, fillOpacity } = part, { height, ink } = drawPart(part, scene);
    if (ground) items.push({ x, y, w, h: height, fill, opacity: fillOpacity });
    if (part.type === 'map') {
      const picture = await paint(part);
      if (picture) items.push({ x, y, w: picture.w, h: picture.h, jpeg: { blob: await jpegOf(picture.canvas), width: picture.canvas.width, height: picture.canvas.height } });
    } else if (ink.length) items.push(await inkOf(ink, { x, y, w, h: height }, dpi * FINER / INCH));
    frame(part, height, part);
  }
  return sheetPdf({ page: area, title, items });
}

/** 文字や記号の絵 nodes を、背景の透ける画像にする。dots：1mm あたりの点の数 */
async function inkOf(nodes, { x, y, w, h: tall }, dots) {
  const wide = w + BLEED * 2, high = tall + BLEED * 2, fine = Math.min(dots, Math.sqrt(MOST_DOTS / (wide * high))), [width, height] = [wide, high].map((length) => Math.max(1, Math.round(length * fine)));
  const canvas = h('canvas', { width, height }), pen = canvas.getContext('2d', { willReadFrequently: true });
  pen.drawImage(await painted(canvasOf(wide, high, placed({ x: BLEED, y: BLEED }, nodes)), width, height), 0, 0, width, height);
  return { x: x - BLEED, y: y - BLEED, w: wide, h: high, ink: pen.getImageData(0, 0, width, height) };
}

/** JPEG に、細かさ（dpi）の記録を入れる（もともとの記録とは入れ替える）。Word などに貼ったときに、紙の上と同じ大きさになる */
async function jpegWithDpi(blob, dpi) {
  const head = new DataView(await blob.slice(0, 6).arrayBuffer()), rest = head.getUint16(2) === 0xFFE0 ? 4 + head.getUint16(4) : 2, [high, low] = [dpi >> 8, dpi & 255];
  return new Blob([Uint8Array.of(0xFF, 0xD8, 0xFF, 0xE0, 0, 16, 0x4A, 0x46, 0x49, 0x46, 0, 1, 1, 1, high, low, high, low, 0, 0), blob.slice(rest)], { type: 'image/jpeg' });      // 「JFIF」と、1インチあたりの点の数（横・縦）
}

/** PNG に、細かさ（dpi）の記録を入れる */
function pngWithDpi(blob, dpi) {
  const chunk = new Uint8Array(21), view = new DataView(chunk.buffer), dots = Math.round(dpi / INCH * 1000);
  view.setUint32(0, 9);
  chunk.set(new TextEncoder().encode('pHYs'), 4);
  view.setUint32(8, dots);
  view.setUint32(12, dots);
  chunk[16] = 1;                                 // 単位は「1m あたり」
  view.setUint32(17, crc32(chunk.subarray(4, 17)));
  return new Blob([blob.slice(0, PNG_HEAD), chunk, blob.slice(PNG_HEAD)], { type: 'image/png' });
}

async function pngOf(canvas) {
  const blob = await new Promise((resolve) => { canvas.toBlob(resolve, 'image/png'); });
  if (!blob) throw new Problem('画像が大きすぎて作れません。解像度を下げてください。');
  return blob;
}

/** 形式・解像度・切り抜きを選んで、ファイルに保存する */
export async function exportPaper(app) {
  const { sheet } = app, areaOf = (clip) => (clip ? sheet.bounds(PAD) : { x: 0, y: 0, w: sheet.size[0], h: sheet.size[1] }), chosen = await askLayoutExport(areaOf);
  if (!chosen) return;
  const { format, dpi, clip } = chosen, [name, extension] = FORMATS[format], title = titleOf(app), target = await chooseTarget(title, name, extension);
  if (!target) return;
  await exporting(app, 'レイアウトを保存できませんでした', saving(target, async (progress) => {
    const area = areaOf(clip), border = clip ? null : borderOf(sheet);
    let file;
    if (format === 'pdf') file = await pdfOf(app, area, border, dpi, title, progress);
    else {
      const canvas = await pictureOf(app, area, border, dpi, progress);
      progress.onProgress('画像を作っています', 1);
      file = format === 'jpg' ? await jpegWithDpi(await jpegOf(canvas), dpi) : pngWithDpi(await pngOf(canvas), dpi);
    }
    progress.onProgress('ファイルを書き込んでいます', 1);
    await writeTarget(target, file);
    notify('success', 'レイアウトを保存しました', `${savedName(target)}　${clip ? 'グラフィックス範囲' : sheet.name}・${dpi} DPI・${bytes(file.size)}`);
  }));
}
