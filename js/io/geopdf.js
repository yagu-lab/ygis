/**
 * 位置情報の付いた PDF（GeoPDF）を作る。1ページに、区切って描いた地図の画像（JPEG）を並べるだけの、単純な形。
 *  位置情報は、同じ内容を、広く使われている2つの書き方で入れる：
 *   /VP の中の /Measure：四隅の緯度・経度（GPTS）と、ページの中の位置（BBox・LPTS）、座標系（GCS）。QGIS の「地理参照情報を追加」と同じ書き方で、「オフライン山図」が読む
 *   /LGIDict：ページの位置から地図の座標への変換行列（CTM）と、投影法（Projection）、地図の枠（Neatline）。両方あると、QGIS はこちらを読む
 *  読む側が見つけやすいよう、どちらも圧縮せず、ふつうの文字で書く。
 */
import { getCrs, prjText, toLonLat } from '../core/crs.js';
import { ascii, list, PdfFile, POINTS, real } from './pdf.js';

const GRS80 = { a: 6378137, f: 298.257222101 };

/** 四隅の緯度・経度で書く位置情報。size：ページの大きさ */
function viewport([west, south, east, north], epsg, [width, height]) {
  const corners = [[west, north, 0, 1], [west, south, 0, 0], [east, south, 1, 0], [east, north, 1, 1]], places = corners.map(([e, n]) => toLonLat(epsg, e, n));
  const spots = list(corners.flatMap(([, , x, y]) => [x, y]), 0);
  return `<< /Type /Viewport /Name (YGIS) /BBox ${list([0, 0, width, height], 6)} /Measure << /Type /Measure /Subtype /GEO /Bounds ${spots} `
    + `/GPTS ${list(places.flatMap(([lon, lat]) => [lat, lon]), 12)} /LPTS ${spots} /GCS << /Type /PROJCS /EPSG ${epsg} /WKT ${ascii(prjText(epsg))} >> >> >>`;
}

/** 変換行列と投影法で書く位置情報（平面直角座標系は、横メルカトル図法：TC） */
function lgiDict([west, south, east, north], epsg, [width, height]) {
  const { datum, lat0, lon0 } = getCrs(epsg), text = (value, digits) => ascii(real(value, digits));
  const wkt = prjText(epsg).replace(/\]$/, `,AUTHORITY["EPSG","${epsg}"]]`);      // こちらには EPSG の番号を書く所がないので、説明文に入れる（QGIS が、座標系を番号で見分けられる）
  return `<< /Type /LGIDict /Version (2.1) /Description ${ascii(`EPSG:${epsg}`)} /CTM [${[(east - west) / width, 0, 0, (north - south) / height, west, south].map((value) => text(value, 12)).join(' ')}] `
    + `/Neatline [${[0, 0, 0, height, width, height, width, 0].map((value) => text(value, 6)).join(' ')}] `
    + `/Projection << /Type /Projection /ProjectionType (TC) /Datum << /Description (${datum}) /Ellipsoid << /Description (GRS 1980) /SemiMajorAxis ${text(GRS80.a, 0)} /InvFlattening ${text(GRS80.f, 9)} >> >> `
    + `/OriginLatitude ${text(lat0, 12)} /CentralMeridian ${text(lon0, 12)} /ScaleFactor (0.9999) /FalseEasting (0) /FalseNorthing (0) /Units (M) /WKT ${ascii(wkt)} >> >>`;
}

/**
 * → PDF（Blob）
 * width・height：地図全体の点の数、dpi：1インチの点の数、extent：地図の範囲 [西, 南, 東, 北]（平面直角座標 epsg）、title：題
 * pieces：地図の画像 [{ x, y（左上の点の位置）, width, height, blob（JPEG） }]。重なる所は、後ろのものが上になる
 */
export function geoPdf({ pieces, width, height, dpi, extent, epsg, title }) {
  const point = POINTS / dpi, size = [width * point, height * point], file = new PdfFile();
  const FIRST = 6, draw = pieces.map((piece, i) => `q ${real(piece.width * point, 6)} 0 0 ${real(piece.height * point, 6)} ${real(piece.x * point, 6)} ${real(size[1] - (piece.y + piece.height) * point, 6)} cm /P${i} Do Q\n`).join('');       // FIRST：最初の画像の番号
  file.object('<< /Type /Catalog /Pages 2 0 R /Extensions << /ADBE << /BaseVersion /1.7 /ExtensionLevel 3 >> >> >>');
  file.object('<< /Type /Pages /Kids [3 0 R] /Count 1 >>');
  file.object(`<< /Type /Page /Parent 2 0 R /MediaBox ${list([0, 0, ...size], 6)} /Contents 4 0 R /Resources << /ProcSet [/PDF /ImageC] /XObject << ${pieces.map((_, i) => `/P${i} ${FIRST + i} 0 R`).join(' ')} >> >>\n`
    + `/VP [${viewport(extent, epsg, size)}]\n/LGIDict [${lgiDict(extent, epsg, size)}] >>`);
  file.object(`<< /Length ${draw.length} >>`, draw);
  file.info(title);
  pieces.forEach((piece) => file.jpeg(piece.blob, piece.width, piece.height));
  return file.finish();
}
