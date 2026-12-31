/**
 * 座標参照系
 *  プロジェクト（地図）の座標系は、平面直角座標系 第1系〜第19系（JGD2011＝EPSG:6669〜6687、JGD2000＝EPSG:2443〜2461）。
 *  ベクタの読み込み・書き出しでは、緯度経度・UTM・Webメルカトルも扱い、平面直角座標に変換する。
 *  アプリの中では、座標を常に「東（m）, 北（m）」の順で扱う（QGIS の地図と同じ向き）。
 */

// [系番号, 原点の緯度, 原点の経度, 主な適用区域, おおよその範囲（西, 南, 東, 北）]
const ZONES = [
  [1, 33, 129.5, '長崎・鹿児島の一部島しょ', [128.3, 27, 130.4, 34.8]],
  [2, 33, 131, '福岡・佐賀・熊本・大分・宮崎・鹿児島', [129.7, 30.9, 132.2, 34]],
  [3, 36, 132 + 10 / 60, '山口・島根・広島', [130.8, 33.7, 133.5, 35.7]],
  [4, 33, 133.5, '香川・愛媛・徳島・高知', [132, 32.7, 134.9, 34.6]],
  [5, 36, 134 + 20 / 60, '兵庫・鳥取・岡山', [133.1, 34.1, 135.5, 35.7]],
  [6, 36, 136, '京都・大阪・福井・滋賀・三重・奈良・和歌山', [134.8, 33.4, 136.9, 36.3]],
  [7, 36, 137 + 10 / 60, '石川・富山・岐阜・愛知', [136.1, 34.5, 137.9, 37.6]],
  [8, 36, 138.5, '新潟・長野・山梨・静岡', [137.3, 34.5, 139.9, 38.6]],
  [9, 36, 139 + 50 / 60, '東京・福島・栃木・茨城・埼玉・千葉・群馬・神奈川', [138.4, 34.8, 141.1, 38]],
  [10, 40, 140 + 50 / 60, '青森・秋田・山形・岩手・宮城', [139.4, 37.7, 142.1, 41.6]],
  [11, 44, 140.25, '北海道西部（小樽・函館・伊達・後志など）', [139.3, 41.3, 141.3, 43.5]],
  [12, 44, 142.25, '北海道中央部（札幌・旭川・稚内・留萌など）', [140.9, 41.9, 143.6, 45.6]],
  [13, 44, 144.25, '北海道東部（北見・帯広・釧路・網走・根室）', [142.5, 41.9, 145.9, 44.6]],
  [14, 26, 142, '東京都（小笠原諸島）', [140.8, 24.2, 142.3, 27.8]],
  [15, 26, 127.5, '沖縄本島周辺', [126.6, 26, 128.4, 27.1]],
  [16, 26, 124, '沖縄（宮古・八重山）', [122.9, 24, 125.5, 25]],
  [17, 26, 131, '沖縄（大東諸島）', [131, 24.4, 131.4, 26]],
  [18, 20, 136, '東京都（沖ノ鳥島）', [136, 20.3, 136.2, 20.5]],
  [19, 26, 154, '東京都（南鳥島）', [153.9, 24.2, 154.1, 24.4]],
];
const ROMAN = ['I', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII', 'IX', 'X', 'XI', 'XII', 'XIII', 'XIV', 'XV', 'XVI', 'XVII', 'XVIII', 'XIX'];
const PLANE_BASE = { JGD2011: 6668, JGD2000: 2442 };
const GEOGRAPHIC = { WGS84: 4326, JGD2011: 6668, JGD2000: 4612 };
const UTM_BASE = { WGS84: [32600, 51, 56], JGD2011: [6637, 51, 55], JGD2000: [3046, 51, 55] };   // EPSG = 基準 + 帯番号
const GRS80 = '+ellps=GRS80 +towgs84=0,0,0,0,0,0,0 +units=m +no_defs';

const byEpsg = new Map();
const add = (crs) => byEpsg.set(crs.epsg, crs);
for (const [datum, base] of Object.entries(PLANE_BASE)) {
  for (const [zone, lat0, lon0, area, bounds] of ZONES) {
    add({
      epsg: base + zone, kind: 'plane', zone, datum, area, lat0, lon0, bounds,
      name: `平面直角座標系 第${zone}系（${datum}）`,
      short: `第${zone}系 ${datum}`,
      proj: `+proj=tmerc +lat_0=${lat0} +lon_0=${lon0} +k=0.9999 +x_0=0 +y_0=0 ${GRS80}`,
    });
  }
}
for (const [datum, epsg] of Object.entries(GEOGRAPHIC)) {
  add({ epsg, kind: 'geographic', datum, name: `緯度・経度（${datum}）`, short: `緯度経度 ${datum}`, proj: '+proj=longlat +ellps=WGS84 +towgs84=0,0,0 +no_defs' });
}
for (const [datum, [base, first, last]] of Object.entries(UTM_BASE)) {
  for (let zone = first; zone <= last; zone++) {
    add({ epsg: base + zone, kind: 'utm', zone, datum, name: `UTM座標系 第${zone}帯（${datum}）`, short: `UTM${zone} ${datum}`, proj: `+proj=utm +zone=${zone} ${GRS80}` });
  }
}
add({ epsg: 3857, kind: 'mercator', datum: 'WGS84', name: 'Webメルカトル', short: 'Webメルカトル',
  proj: '+proj=merc +a=6378137 +b=6378137 +lat_ts=0 +lon_0=0 +x_0=0 +y_0=0 +k=1 +units=m +nadgrids=@null +no_defs' });

const listOf = (...kinds) => [...byEpsg.values()].filter(({ kind }) => kinds.includes(kind));
/** 平面直角座標系の一覧（JGD2011 の第1系〜第19系、続いて JGD2000） */
export const planeList = listOf('plane');
/** 投影変換で選べる、そのほかの座標系の一覧（緯度・経度と UTM） */
export const otherList = listOf('geographic', 'utm');

/** EPSG コード → 座標系（対応していなければ undefined） */
export const getCrs = (epsg) => byEpsg.get(epsg);

export const isPlane = (epsg) => byEpsg.get(epsg)?.kind === 'plane';
export const isGeographic = (epsg) => byEpsg.get(epsg)?.kind === 'geographic';
/** 座標の値が、そのまま通じる座標系どうしか（JGD2011 と JGD2000 の、同じ系など。測地系の間のわずかなずれは、補正しない） */
export const isSameFrame = (a, b) => a === b || byEpsg.get(a)?.proj === byEpsg.get(b)?.proj;

const datumOf = (text) => {
  if (/JGD[_\s-]?2011/i.test(text)) return 'JGD2011';
  if (/JGD[_\s-]?2000/i.test(text)) return 'JGD2000';
  return /WGS[_\s-]*(19)?84/i.test(text) ? 'WGS84' : null;
};

/** 横メルカトル図法の原点の緯度・経度 → 平面直角座標系の系番号（なければ 0） */
const zoneFromOrigin = (lat, lon) => ZONES.find(([, la, lo]) => Math.abs(la - lat) < 1e-4 && Math.abs(lo - lon) < 1e-4)?.[0] ?? 0;

/** 説明文に書かれている系番号（なければ 0） */
function zoneFromText(t) {
  const digits = t.match(/Japan[_\s]Zone[_\s](\d{1,2})\b/i) ?? t.match(/平面直角座標系?\s*第?\s*(\d{1,2})\s*系/);
  if (digits) return +digits[1] <= ZONES.length ? +digits[1] : 0;
  const roman = t.match(/Plane[_\s]Rectangular[_\s]CS[_\s]+([IVX]+)\b/i);
  if (roman) return ROMAN.indexOf(roman[1].toUpperCase()) + 1;
  const parameter = (name) => Number(t.match(new RegExp(`${name}"\\s*,\\s*(-?[\\d.]+)`, 'i'))?.[1] ?? NaN);
  return zoneFromOrigin(parameter('Latitude[_ ]of[_ ](?:natural[_ ])?origin'), parameter('(?:Central[_ ]Meridian|Longitude of natural origin)'));
}

/**
 * 旧日本測地系（Tokyo Datum、ベッセル楕円体。2002年3月まで使われていた）の番号：
 * 平面直角座標系 第1系〜第19系＝30161〜30179、UTM＝3092〜3096、緯度経度＝4301、測地系＝6301、楕円体＝7004
 */
const isTokyoCode = (code) => (code > 30160 && code < 30180) || (code > 3091 && code < 3097) || [4301, 6301, 7004].includes(code);
const TOKYO_TEXT = /Tokyo|Bessel|6377397/i;
const tokyo = (zone) => ({ other: `旧日本測地系（Tokyo Datum）${zone ? `第${zone}系` : ''}`, tokyo: true });

/** 読み込めない座標系のときに見せる説明。advice：対応している座標系へ直す方法 */
export function refusal({ other, tokyo: old }, advice) {
  return old ? `${other} のデータは、約 400 m ずれるため読み込めません。${advice}`
    : `座標系「${other}」には対応していません。${advice}`;
}

/**
 * 座標系の説明文（.prj や GeoTIFF の説明、EPSG の番号）を調べる。
 * → { epsg }：対応している座標系 ／ { other, tokyo（旧日本測地系か） }：対応していない座標系（表示用の名前）／ {}：分からない
 */
export function detectFromText(text) {
  const t = String(text ?? '').trim();
  if (!t) return {};
  const codes = [...t.matchAll(/EPSG["',:\s]+(\d{4,5})/gi)].map((m) => +m[1]);
  // 旧日本測地系は、名前が「Japan_Zone_5」のように今の座標系と紛らわしいので、先に見分ける（適用区域の地名の Tokyo には惑わされない）
  if ((TOKYO_TEXT.test(t) || codes.some(isTokyoCode)) && !/JGD/i.test(t)) {
    const code = codes.find((c) => c > 30160 && c < 30180);
    return tokyo(code ? code - 30160 : zoneFromText(t));
  }
  const geographicOnly = /^\s*(GEOGC|GEODC)/i.test(t);
  const last = codes.at(-1);
  // 投影座標系の説明文には、もとになる緯度経度のコードも入っている。それだけが見つかったときは採用しない
  if (byEpsg.has(last) && (byEpsg.get(last).kind !== 'geographic' || !/PROJC/i.test(t))) return { epsg: last };

  const datum = datumOf(t);
  const zone = zoneFromText(t);
  if (zone) return { epsg: (PLANE_BASE[datum] ?? PLANE_BASE.JGD2011) + zone };
  const utm = t.match(/UTM[_\s]zone[_\s](\d{2})N/i);
  const utmCode = utm && datum ? UTM_BASE[datum][0] + +utm[1] : 0;
  if (byEpsg.has(utmCode)) return { epsg: utmCode };
  if (/Pseudo[_\s-]*Mercator|Web[_\s]Mercator/i.test(t)) return { epsg: 3857 };
  if ((geographicOnly || /CRS84/i.test(t)) && (datum || /CRS84/i.test(t))) return { epsg: GEOGRAPHIC[datum] ?? 4326 };
  if (/PROJC|GEOGC/i.test(t)) return { other: t.match(/"([^"]+)"/)?.[1] ?? t.slice(0, 40) };
  return last ? { other: `EPSG:${last}` } : {};
}

/** GeoTIFF の座標情報（GeoKeys）を調べる。戻り値は detectFromText と同じ */
export function detectFromGeoKeys(keys) {
  if (!keys) return {};
  const code = keys.ProjectedCSTypeGeoKey;
  if (byEpsg.has(code)) return { epsg: code };
  const text = [keys.GTCitationGeoKey, keys.PCSCitationGeoKey, keys.GeogCitationGeoKey].filter(Boolean).join(' ');
  const origin = zoneFromOrigin(keys.ProjNatOriginLatGeoKey, keys.ProjNatOriginLongGeoKey);
  const codes = [code, keys.GeographicTypeGeoKey, keys.GeogGeodeticDatumGeoKey, keys.GeogEllipsoidGeoKey];
  if (!/JGD/i.test(text) && (codes.some(isTokyoCode) || Math.abs(keys.GeogSemiMajorAxisGeoKey - 6377397) < 1)) {
    return tokyo(code > 30160 && code < 30180 ? code - 30160 : zoneFromText(text) || origin);
  }
  const fromText = detectFromText(text);
  if (fromText.epsg || fromText.other) return fromText;
  // 利用者定義の横メルカトル図法：原点の緯度・経度から系を見つける
  if (origin) return { epsg: (datumOf(text) === 'JGD2000' || keys.GeographicTypeGeoKey === GEOGRAPHIC.JGD2000 ? PLANE_BASE.JGD2000 : PLANE_BASE.JGD2011) + origin };
  if (code && code !== 32767) return { other: `EPSG:${code}` };
  if (keys.GTModelTypeGeoKey === 2) return { epsg: GEOGRAPHIC.WGS84 };
  return {};
}

const converters = new Map();
/** from → to の座標変換の関数（[東, 北] または [経度, 緯度] を受け取り、同じ形で返す） */
export function transformer(from, to) {
  if (isSameFrame(from, to)) return (point) => point;
  const key = `${from}>${to}`;
  if (!converters.has(key)) {
    const converter = self.proj4(byEpsg.get(from).proj, byEpsg.get(to).proj);
    converters.set(key, (point) => converter.forward([point[0], point[1]]));
  }
  return converters.get(key);
}

/** [東, 北] → [経度, 緯度] */
export const toLonLat = (epsg, e, n) => transformer(epsg, GEOGRAPHIC.WGS84)([e, n]);
/** [経度, 緯度] → [東, 北] */
export const fromLonLat = (epsg, lon, lat) => transformer(GEOGRAPHIC.WGS84, epsg)([lon, lat]);

/** 座標の範囲 [西, 南, 東, 北] が、日本のあたりの緯度・経度らしいか */
export const looksLonLat = (box) => !!box && box[0] >= 120 && box[2] <= 160 && box[1] >= 20 && box[3] <= 50;

/** 座標の範囲 box が、座標系 epsg のものとしておかしいときの、理由（よければ空） */
export function misfitOf(box, epsg) {
  const isDegrees = byEpsg.get(epsg).kind === 'geographic';
  if (isDegrees && Math.max(...box.map(Math.abs)) > 180) return '緯度・経度の座標系なのに、座標の値が大きすぎます。';
  return !isDegrees && looksLonLat(box) ? '座標の値が、緯度・経度のようです。' : '';
}

/** 系のおおよその範囲を、平面直角座標の [西, 南, 東, 北] で返す */
export function zoneExtent(epsg) {
  const { bounds: [west, south, east, north] } = byEpsg.get(epsg);
  const corners = [[west, south], [east, south], [west, north], [east, north]].map(([lon, lat]) => fromLonLat(epsg, lon, lat));
  const e = corners.map((c) => c[0]), n = corners.map((c) => c[1]);
  return [Math.min(...e), Math.min(...n), Math.max(...e), Math.max(...n)];
}

/** その経度・緯度に合いそうな平面直角座標系の EPSG。系は県ごとに決まっているので、あくまで目安 */
function suggestZone(lon, lat, base) {
  const outside = ([, , , , [west, south, east, north]]) => Math.hypot(Math.max(west - lon, 0, lon - east), Math.max(south - lat, 0, lat - north));
  const score = (zone) => outside(zone) * 100 + Math.abs(lon - zone[2]);
  return base + ZONES.reduce((best, zone) => (score(zone) < score(best) ? zone : best))[0];
}

/** 範囲 [西, 南, 東, 北]（座標系 epsg）の真ん中に合いそうな平面直角座標系の EPSG。測地系も、もとに合わせる（WGS84 なら JGD2011） */
export const zoneFor = ([west, south, east, north], epsg) => suggestZone(...toLonLat(epsg, (west + east) / 2, (south + north) / 2), PLANE_BASE[byEpsg.get(epsg).datum] ?? PLANE_BASE.JGD2011);

/** シェイプファイルの .prj に書く説明文（ESRI 形式。平面直角座標系・UTM・緯度経度） */
export function prjText(epsg) {
  const { kind, datum, zone, lat0, lon0 } = byEpsg.get(epsg), name = datum === 'WGS84' ? 'WGS_1984' : datum.replace('JGD', 'JGD_');
  const spheroid = datum === 'WGS84' ? 'SPHEROID["WGS_1984",6378137.0,298.257223563]' : 'SPHEROID["GRS_1980",6378137.0,298.257222101]';
  const degrees = `GEOGCS["GCS_${name}",DATUM["D_${name}",${spheroid}],PRIMEM["Greenwich",0.0],UNIT["Degree",0.0174532925199433]]`;
  if (kind === 'geographic') return degrees;
  const [title, east, meridian, scale, origin] = kind === 'utm' ? [`UTM_Zone_${zone}N`, '500000.0', `${zone * 6 - 183}.0`, 0.9996, '0.0'] : [`Japan_Zone_${zone}`, '0.0', lon0, 0.9999, lat0.toFixed(1)];
  return `PROJCS["${name}_${title}",${degrees},PROJECTION["Transverse_Mercator"],PARAMETER["False_Easting",${east}],PARAMETER["False_Northing",0.0],PARAMETER["Central_Meridian",${meridian}],`
    + `PARAMETER["Scale_Factor",${scale}],PARAMETER["Latitude_Of_Origin",${origin}],UNIT["Meter",1.0]]`;
}
