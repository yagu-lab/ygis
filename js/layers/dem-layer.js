/**
 * 数値のラスタレイヤ（DEM・DSM・DCM・SLOPE・その他）：値の表と、その見た目の設定を持つ。
 *  値の表（w・h・rx・ry・data）は元データのまま持ち、読み取りや計算には常にこれを使う。画面に描くための、縮小した表と区画（drawn）は、別に持つ。
 *  kind：'dem' 地盤標高（地面の標高。3D と計測に使う）／ 'dsm' 表層標高（木や建物の上の標高）／ 'dcm' 樹冠高（地面からの木の高さ）／ 'slope' 傾斜（度）／ 'other' その他（CS立体図など）
 */
import { degreesOf, rise } from '../analysis/horn.js';
import { within } from '../core/format.js';
import { NODATA_LIMIT, NODE_CELLS } from '../io/dem-format.js';
import { equalClasses, isClasses, isPalette, isStops, OWN_RAMP, paletteClasses, PRESETS, RAMPS } from '../map/color-ramps.js';
import { LayerNode } from './layer-node.js';

export const RASTER_KINDS = { dem: 'DEM（地盤標高）', dsm: 'DSM（表層標高）', dcm: 'DCM（樹冠高）', slope: 'SLOPE（傾斜）', other: 'OTHER（その他）' };
/** 標高の入ったラスタ（DEM・DSM）か。等高線や水の流れの、もとにできる */
export const hasHeights = ({ type, kind }) => type === 'dem' && ['dem', 'dsm'].includes(kind);
const UNITS = { slope: '°', other: '' };                // 値の単位の、初めの文字。そのほかの種類は m
export const UNIT_LENGTH = 12, MOST_DECIMALS = 6;       // 単位の文字数と、小数のけた数の限度
const NAMES = [
  ['other', /aspect|傾斜方位|斜面方位/i], ['slope', /slope|傾斜|勾配/i],
  ['other', /shade|curv|方位|陰影|曲率|起伏|雨量|降水|(^|[^a-z])(cs|twi|ndvi)([^a-z]|$)/i],
  ['dcm', /dcm|chm|樹冠|林冠|樹高|canopy/i], ['dsm', /dsm|表層/i], ['dem', /dem|dtm|地盤|標高/i],
];
/** ファイルの名前から分かる種類（分からなければ null） */
export const kindByName = (name) => NAMES.find(([, pattern]) => pattern.test(name))?.[0] ?? null;

/** 種類に合った、最初の見た目。mode：'relief' 陰影＋塗り分け ／ 'color' 塗り分け ／ 'shade' 陰影。palette があるものは階級区分、ないものは連続の色で塗る */
const FIRST = {
  dem: ({ min, max }) => ({ mode: 'relief', ramp: 'soil', min, max }),
  dsm: ({ min, max }) => ({ mode: 'relief', ramp: 'forest', min, max }),
  dcm: ({ high }) => ({ mode: 'relief', ramp: 'canopy', min: 0, max: Math.max(5, Math.ceil(high)), palette: 'tree' }),
  slope: ({ high }) => ({ mode: 'color', ramp: 'spectral', min: 0, max: Math.max(5, Math.ceil(high)), palette: 'slope' }),
  other: ({ min, max }) => ({ mode: 'color', ramp: 'gray', min, max }),
};
const FIRST_CLASSES = 5;                                // 連続の色で始まる種類を、階級区分に切り替えたときの階級の数
function firstStyle(kind, stats) {
  const { palette, ...look } = FIRST[kind](stats), source = palette ?? look.ramp;
  return {
    ...look,
    stops: [],                    // ramp が OWN_RAMP のときの色の並び [[位置 0〜1, 色]…]（QGIS のスタイルから読み込んだもの）
    reversed: false,
    classed: !!palette,           // 階級区分で塗るか（false なら連続）
    palette: source,              // 階級の色のもと（color-ramps.js の PRESETS か RAMPS）
    classes: palette in PRESETS ? paletteClasses(palette) : equalClasses({ ...look, palette: source }, FIRST_CLASSES),
    unit: UNITS[kind] ?? 'm',     // 凡例などで、値のうしろに付ける文字（自由に変えられる）
    decimals: -1,                 // 凡例と階級の一覧に出す、小数のけた数（-1 なら自動。color-ramps.js の decimalsOf）
    azimuth: 315,                 // 光の来る方角（北から時計回り・度）
    altitude: 45,                 // 光の高さ（度）
    strength: 1,                  // 陰影の濃さ 0〜1.5
    stands: false,                // 森の立体化：3D で、地面の上に木の高さだけ立てるか（DCM。2D に戻すと切れる）
    least: 5,                     // 森の立体化で、これより低い所は木がないとみなし、透明にする m
    balance: 0.5,                 // 森の立体化の「天然林の範囲」のつまみの位置 0〜1（大きいほど、天然林とみなす所が増える。forest.js の boundaryAt）
  };
}

/** ファイルに記録されていた見た目の設定が、いまの版で使えるものかを調べる関数 */
export const RASTER_CHECKS = { mode: (value) => ['relief', 'color', 'shade'].includes(value), ramp: (value) => value === OWN_RAMP || Object.hasOwn(RAMPS, value), stops: isStops,
  palette: isPalette, classes: (value) => isClasses(value ?? undefined), unit: (value) => value.length <= UNIT_LENGTH, decimals: (value) => Number.isInteger(value) && value >= -1 && value <= MOST_DECIMALS,
  azimuth: within(0, 360), altitude: within(0, 90), strength: within(0, 1.5), least: within(0, 100), balance: within(0, 1) };

export class DemLayer extends LayerNode {
  type = 'dem';
  kind = 'dem';
  isRaster = true;

  /** raster：raster-worker.js の結果、source：元ファイルへの参照、origin：読み込んだファイルの中身（どちらも open-files.js） */
  constructor(name, raster, source, origin) {
    super();
    this.name = name;
    this.raster = raster;
    this.source = source;
    this.origin = origin;
    this.epsg = raster.epsg;      // ファイルに座標系の情報がなければ null（読み込み後に選んでもらう）
    const { w, h, rx, ry, x0, y0, data, stats, drawn, grid } = raster;
    // drawn：画面に描くための { w, h, rx, ry, levels（[0] が一番細かく、以降 1/2 ずつの縮小）, nodes }、grid：元ファイルの表の大きさ・型・間引き
    Object.assign(this, { w, h, rx, ry, x0, y0, data, stats, drawn, grid });
    this.style = firstStyle(this.kind, stats);
  }

  get fileName() { return this.source.files[0].name; }
  setKind(kind) {
    this.kind = kind;
    this.resetStyle();
  }

  /** 種類に合った、初めの見た目に戻す */
  resetStyle() { Object.assign(this.style, firstStyle(this.kind, this.stats)); }

  /** 値の表を共有する、見た目だけ別のレイヤ */
  duplicate() {
    const { kind, epsg, opacity, credit } = this;
    return Object.assign(new DemLayer(this.name, this.raster, this.source, this.origin), { kind, epsg, opacity, credit, style: { ...this.style } });
  }

  /** 値の表と、それを平均して縮めたもの [{ data, w, h, scale（元のセルの何倍か） }]（細かい順） */
  get tables() {
    const { data, w, h, rx, drawn } = this, first = Math.round(drawn.rx / rx), reduced = drawn.levels.map((level, k) => ({ ...level, scale: first * 2 ** k }));
    return first > 1 ? [{ data, w, h, scale: 1 }, ...reduced] : reduced;
  }

  /** 範囲 [西, 南, 東, 北] */
  get extent() {
    return [this.x0, this.y0 - this.h * this.ry, this.x0 + this.w * this.rx, this.y0];
  }

  /** i 列 j 行のセルの標高（なければ null） */
  #cell(i, j) {
    if (i < 0 || j < 0 || i >= this.w || j >= this.h) return null;
    const z = this.data[j * this.w + i];
    return z < NODATA_LIMIT ? null : z;
  }

  #column(e) { return Math.floor((e - this.x0) / this.rx); }
  #row(n) { return Math.floor((this.y0 - n) / this.ry); }

  /** その地点を含むセルの標高（QGIS の「地物情報表示」と同じ値）。なければ null */
  valueAt(e, n) {
    return this.#cell(this.#column(e), this.#row(n));
  }

  /** 値のない地点から reach m 以内に、値のあるセルがあれば、そのセルの中へ寄せた地点 [東, 北]（なければ null）。セルの境目のちょうど上の地点は、東・南側のセルに入るため */
  inward(e, n, reach) {
    const u = (e - this.x0) / this.rx, v = (this.y0 - n) / this.ry;
    const besideColumn = Math.abs(u - Math.round(u)) * this.rx < reach, besideRow = Math.abs(v - Math.round(v)) * this.ry < reach;
    if (!besideColumn && !besideRow) return null;
    for (const x of besideColumn ? [e, e - reach, e + reach] : [e]) {
      for (const y of besideRow ? [n, n + reach, n - reach] : [n]) if (this.valueAt(x, y) !== null) return [x, y];
    }
    return null;
  }

  /** まわり4セルからなめらかに補間した標高（地形の表面。距離・面積の計算に使う）。なければ null */
  heightAt(e, n) {
    if (this.valueAt(e, n) === null) return null;
    const u = (e - this.x0) / this.rx - 0.5, v = (this.y0 - n) / this.ry - 0.5;
    const i = Math.floor(u), j = Math.floor(v), fu = u - i, fv = v - j;
    const a = this.#cell(i, j), b = this.#cell(i + 1, j), c = this.#cell(i, j + 1), d = this.#cell(i + 1, j + 1);
    // 縁や NoData の隣では、値のあるセルだけで重みをつけ直す
    const wa = a === null ? 0 : (1 - fu) * (1 - fv), wb = b === null ? 0 : fu * (1 - fv);
    const wc = c === null ? 0 : (1 - fu) * fv, wd = d === null ? 0 : fu * fv;
    return (a * wa + b * wb + c * wc + d * wd) / (wa + wb + wc + wd);
  }

  /** その地点のセルの傾斜（度）。まわり3×3セルから求める（QGIS の「傾斜」と同じ Horn の方法）。端や NoData の隣は null */
  slopeAt(e, n) {
    const i = this.#column(e), j = this.#row(n), { w, data } = this;
    if (i < 1 || j < 1 || i >= w - 1 || j >= this.h - 1) return null;
    const k = j * w + i;
    const a = data[k - w - 1], b = data[k - w], c = data[k - w + 1], d = data[k - 1], f = data[k + 1], g = data[k + w - 1], h = data[k + w], m = data[k + w + 1];
    if (Math.min(a, b, c, d, data[k], f, g, h, m) < NODATA_LIMIT) return null;
    return degreesOf(rise(a, d, g, c, f, m, this.rx), rise(a, b, c, g, h, m, this.ry));
  }

  /** 範囲を含む区画の [最低, 最高]（なければ null）。描いている面の高さの範囲で、正確な最低・最高より広めだが、範囲の広さによらず速い */
  boundsWithin([west, south, east, north]) {
    const { w, h, rx, ry, nodes } = this.drawn, limit = (value, size) => Math.max(0, Math.min(size - 1, Math.floor(value)));
    const columns = [west, east].map((e) => limit((e - this.x0) / rx, w)), rows = [north, south].map((n) => limit((this.y0 - n) / ry, h));
    let level = 0;
    while (level < nodes.length - 1 && Math.max(columns[1] - columns[0], rows[1] - rows[0]) > (NODE_CELLS << level) * 4) level++;
    const { nx, range } = nodes[level], size = NODE_CELLS << level;
    let min = Infinity, max = -Infinity;
    for (let q = Math.floor(rows[0] / size); q <= Math.floor(rows[1] / size); q++) {
      for (let p = Math.floor(columns[0] / size); p <= Math.floor(columns[1] / size); p++) {
        min = Math.min(min, range[(q * nx + p) * 2]);
        max = Math.max(max, range[(q * nx + p) * 2 + 1]);
      }
    }
    return max >= min ? [min, max] : null;
  }

  /** 範囲 [西, 南, 東, 北] の中のセルの値を、1つずつ visit に渡す。広いときは約100万点に間引く */
  #eachWithin([west, south, east, north], visit) {
    const a = Math.max(0, this.#column(west)), b = Math.min(this.w - 1, this.#column(east));
    const c = Math.max(0, this.#row(north)), d = Math.min(this.h - 1, this.#row(south));
    const step = Math.max(1, Math.floor(Math.sqrt(((b - a) * (d - c)) / 1e6)));
    for (let j = c; j <= d; j += step) {
      for (let i = a; i <= b; i += step) {
        const z = this.data[j * this.w + i];
        if (z >= NODATA_LIMIT) visit(z);
      }
    }
  }

  /** 範囲 [西, 南, 東, 北] の中の最低・最高（なければ null） */
  rangeWithin(extent) {
    let min = Infinity, max = -Infinity;
    this.#eachWithin(extent, (z) => {
      if (z < min) min = z;
      if (z > max) max = z;
    });
    return max >= min ? [min, max] : null;
  }

  /** 範囲 [西, 南, 東, 北] の中にある階級の番号（低い方から）。limits：階級の境界の値 */
  classesWithin(extent, limits) {
    const found = new Uint8Array(limits.length + 1), last = limits.length;
    this.#eachWithin(extent, (z) => {
      let k = 0;
      while (k < last && z > limits[k]) k++;
      found[k] = 1;
    });
    return [...found.keys()].filter((k) => found[k]);
  }
}
