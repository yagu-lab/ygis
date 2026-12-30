/**
 * 印刷レイアウトの PDF：1ページに、奥のものから順に描く。ページの大きさは、用紙（またはクリップした範囲）と、ぴったり同じ。
 *  枠線・背景は線と塗りのまま、マップフレームの地図は JPEG、文字や記号は、にじまない画像（圧縮しても元のまま。背景は透ける）にする。
 */
import { list, PdfFile, POINTS, real } from './pdf.js';

const PER_MM = POINTS / 25.4;
const FIRST = 6;                       // 最初の画像の番号

const rgb = (color) => [1, 3, 5].map((at) => real(parseInt(color.slice(at, at + 2), 16) / 255, 4)).join(' ');
const numbers = (...values) => values.map((value) => real(value, 5)).join(' ');
const packed = (bytes) => new Response(new Blob([bytes]).stream().pipeThrough(new CompressionStream('deflate'))).blob();

/** 透ける画像の点を、色と濃さに分ける。透明な点には、すぐ前の点の色を入れておく（拡大したとき、文字のふちに別の色がにじまないように） */
function split({ data }) {
  const count = data.length / 4, colors = new Uint8Array(count * 3), depths = new Uint8Array(count);
  let from = 0;
  while (from < data.length && !data[from + 3]) from += 4;
  if (from === data.length) from = 0;
  for (let i = 0; i < count; i++) {
    depths[i] = data[i * 4 + 3];
    if (depths[i]) from = i * 4;
    for (let k = 0; k < 3; k++) colors[i * 3 + k] = data[from + k];
  }
  return [colors, depths];
}

/**
 * → PDF（Blob）。長さは mm（用紙の左上から）
 * page：ページにする範囲 { x, y, w, h }、title：題
 * items：奥から順に { x, y, w, h, … } の一覧。中身は、次のどれか
 *   { fill, opacity }（塗り）、{ line, thickness }（線）、{ jpeg: { blob, width, height } }（地図）、{ ink: ImageData }（文字や記号）
 */
export async function sheetPdf({ page, title, items }) {
  const [width, height] = [page.w * PER_MM, page.h * PER_MM], file = new PdfFile(), images = [], opacities = [];
  let next = FIRST;
  const draw = [`q ${numbers(PER_MM, 0, 0, -PER_MM, -page.x * PER_MM, height + page.y * PER_MM)} cm`];             // 用紙の左上から、mm で書けるようにする
  for (const { x, y, w, h, fill, opacity, line, thickness, jpeg, ink } of items) {
    if (fill) {
      if (!opacities.includes(opacity)) opacities.push(opacity);
      draw.push(`q /G${opacities.indexOf(opacity)} gs ${rgb(fill)} rg ${numbers(x, y, w, h)} re f Q`);
    } else if (line) draw.push(`q ${rgb(line)} RG ${numbers(thickness)} w ${numbers(x, y, w, h)} re S Q`);
    else {
      draw.push(`q ${numbers(w, 0, 0, -h, x, y + h)} cm /P${images.length} Do Q`);
      images.push({ number: next, jpeg, ink });
      next += jpeg ? 1 : 2;                      // 透ける画像は、色と濃さの2つに分けて入れる
    }
  }
  draw.push('Q\n');
  const contents = draw.join('\n');

  file.object('<< /Type /Catalog /Pages 2 0 R >>');
  file.object('<< /Type /Pages /Kids [3 0 R] /Count 1 >>');
  file.object(`<< /Type /Page /Parent 2 0 R /MediaBox ${list([0, 0, width, height], 4)} /Contents 4 0 R /Resources << /ProcSet [/PDF /ImageC] /XObject << ${images.map(({ number }, i) => `/P${i} ${number} 0 R`).join(' ')} >> `
    + `/ExtGState << ${opacities.map((opacity, i) => `/G${i} << /Type /ExtGState /ca ${real(opacity, 3)} >>`).join(' ')} >> >> >>`);
  file.object(`<< /Length ${contents.length} >>`, contents);
  file.info(title);
  for (const { number, jpeg, ink } of images) {
    if (jpeg) { file.jpeg(jpeg.blob, jpeg.width, jpeg.height); continue; }
    const [colors, depths] = await Promise.all(split(ink).map(packed)), look = `/Type /XObject /Subtype /Image /Width ${ink.width} /Height ${ink.height} /BitsPerComponent 8 /Filter /FlateDecode`;
    file.object(`<< ${look} /ColorSpace /DeviceRGB /SMask ${number + 1} 0 R /Length ${colors.size} >>`, colors);
    file.object(`<< ${look} /ColorSpace /DeviceGray /Length ${depths.size} >>`, depths);
  }
  return file.finish();
}
