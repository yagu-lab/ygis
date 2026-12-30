/** 地形フォロー用 DSM 変換：DSM を切り抜き、ジオイド高を足して楕円体高にし、WGS84 の GeoTIFF に書き出す */
import { areaOf, areNeighbors, finestOf, frameOf, gridAround, lay } from '../analysis/mosaic.js';
import { isPlane, looksLonLat, toLonLat } from '../core/crs.js';
import { bytes, num, short } from '../core/format.js';
import { Problem } from '../core/problem.js';
import { breather } from '../core/turns.js';
import { NODATA, NODATA_LIMIT } from '../io/dem-format.js';
import { writeGeoTiff } from '../io/geotiff-writer.js';
import { hasHeights } from '../layers/dem-layer.js';
import { putText } from '../ui/clipboard.js';
import { h } from '../ui/dom.js';
import { outlinesOf, placeProblem, polygonItems } from './flight-area.js';

const GEOID_PAGE = 'https://vldb.gsi.go.jp/sokuchi/surveycalc/geoid/calcgh/calcframe.html';      // 国土地理院「ジオイド高計算」
const NO_VALUE = -9999;                          // 出力の「値なし」（DJI Pilot 2 で読めることが確かめられている値）
const CELLS = [0.5, 1, 2, 5, 10];                // 選べる出力解像度 m
const MOST_CELLS = 8e7;                          // 出力のセルの数の上限（ブラウザのメモリを使いすぎないため）
const HEAVY = 80 * 1048576;                      // DJI Pilot 2 で、これより大きいと読み込めないことがある（運用での実測のめやす）
const USUAL_GEOID = [20, 50];                    // 日本のジオイド高の、おおよその範囲 m
const BAND_ROWS = 256;                           // 一度に集める、もとの DSM の行の数

const known = new WeakMap();                     // DSM → 前に入れたジオイド高（起動している間だけ。解像度を変えてやり直すときのため）

/** 選べる DSM・DEM。となり合うものが何枚もあれば、つなげたものを先に並べる */
function heightItems({ layers }) {
  const own = layers.filter(hasHeights), singles = own.filter(({ raster }, i) => own.findIndex((layer) => layer.raster === raster) === i), of = (wanted) => singles.filter(({ kind }) => kind === wanted);
  const joined = [['dsm', 'DSM'], ['dem', 'DEM']].map(([kind, title]) => ({ title, rasters: of(kind) })).filter(({ rasters }) => areNeighbors(rasters));
  return [...joined.map(({ title, rasters }) => ({ name: rasters[0].name, layers: rasters, label: `${title} をつなげて使う（${rasters.length} 枚）` })), ...[...of('dsm'), ...of('dem')].map((layer) => ({ name: layer.name, layers: [layer] }))];
}

/** 変換する範囲：{ rings（切り抜く範囲の、外周の輪。切り抜かないなら null）, box（DSM のある所との重なり [西, 南, 東, 北]）, cell（1セルの大きさ m） } */
function planOf({ dsm, epsg, range, margin, cell }) {
  const { rx, ry } = finestOf(dsm.layers), size = cell || Math.sqrt(rx * ry);
  if (!range) return { rings: null, box: frameOf(dsm.layers), cell: size };
  const [{ epsg: own, sourceExtent }] = range.layers, { areas, box } = outlinesOf(range.features, own ?? (looksLonLat(sourceExtent) ? 4326 : epsg), epsg), reach = margin + size;          // 1セル広く取り出し、縁のセルも、まわりのセルから補間できるようにする
  return { rings: areas.map(({ ring }) => ring), box: box ? frameOf(dsm.layers, [box[0] - reach, box[1] - reach, box[2] + reach, box[3] + reach]) : [0, 0, 0, 0], cell: size };
}
const isReady = ({ dsm, epsg, range, margin }) => !!dsm && !!epsg && (!range || margin >= 0);
const countOf = ({ box, cell }) => areaOf(box) / cell ** 2;

/** 緯度・経度の1つ。値を押すと、コピーできる */
function copyButton(name, value) {
  const button = h('button.copy-value', { type: 'button', title: `${name}をコピー`, onclick: async () => {
    const isDone = await putText(value);
    button.textContent = isDone ? 'コピーしました' : 'コピーできません';
    setTimeout(() => { button.textContent = value; }, 1200);
  } }, value);
  return h('span.copy-pair', {}, name, button);
}

/** ジオイド高の欄の下：調べる地点（範囲の真ん中）と、値がいつもと違うときの一言 */
function geoidNotes(values) {
  if (!isReady(values)) return [];
  const { box } = planOf(values), { epsg, geoid } = values;
  if (!areaOf(box)) return [];
  const [lon, lat] = toLonLat(epsg, (box[0] + box[2]) / 2, (box[1] + box[3]) / 2);
  return [h('div.copy-row', {}, '範囲の中心：', copyButton('緯度', lat.toFixed(6)), copyButton('経度', lon.toFixed(6))), (geoid < USUAL_GEOID[0] || geoid > USUAL_GEOID[1]) && h('p.problem', {}, `日本のジオイド高は、およそ ${USUAL_GEOID.join('〜')} m です。`)].filter(Boolean);
}

/** 出力解像度の欄の下：できあがる大きさの見込み */
function sizeNote(values) {
  const count = isReady(values) ? countOf(planOf(values)) : 0;
  return count ? `約 ${count >= 1e4 ? `${num(count / 1e4)} 万セル` : `${num(count)} セル`}・圧縮前で ${bytes(count * 4)}` : '';
}

/** DSM から、範囲 box を、1セル cell m の升目で取り出す。もとより粗いときは、その升目に入るセルの平均にする → 裏側（ellipsoid-worker.js）に渡す grid */
async function gather(rasters, box, cell, progress) {
  const base = finestOf(rasters), fine = gridAround(base, box), { rx, ry, x0, y0 } = fine, isOne = rasters.length === 1, rest = breather(progress);
  const [wide, tall] = isOne ? [Math.min(fine.w, base.w - fine.left), Math.min(fine.h, base.h - fine.top)] : [fine.w, fine.h], isKept = cell <= Math.max(rx, ry) * 1.001;
  const size = isKept ? { rx, ry, w: wide, h: tall } : { rx: cell, ry: cell, w: Math.ceil(wide * rx / cell - 1e-6), h: Math.ceil(tall * ry / cell - 1e-6) }, { w } = size;
  const z = new Float32Array(w * size.h).fill(NODATA), buffer = isOne ? null : new Float32Array(wide * BAND_ROWS), sum = new Float64Array(w), count = new Uint32Array(w);
  const columnOf = Int32Array.from({ length: wide }, (_, i) => Math.min(w - 1, Math.floor((i + 0.5) * rx / size.rx))), rowOf = (j) => Math.min(size.h - 1, Math.floor((j + 0.5) * ry / size.ry));
  for (let from = 0; from < tall; from += BAND_ROWS) {
    const rows = Math.min(BAND_ROWS, tall - from), tell = (ratio) => rest(isOne ? 'DSM を読み取っています' : 'DSM をつなげています', (from + rows * ratio) / tall);
    if (!isOne) await lay(rasters, { rx, ry, x0, y0: y0 - from * ry, w: wide, h: rows }, buffer.fill(NODATA), { start: 0, stride: wide }, tell);
    const data = buffer ?? base.data, [start, stride] = isOne ? [(fine.top + from) * base.w + fine.left, base.w] : [0, wide];
    for (let j = 0; j < rows; j++) {
      const line = start + j * stride, row = rowOf(from + j);
      if (isKept) { z.set(data.subarray(line, line + wide), row * w); continue; }
      for (let i = 0; i < wide; i++) {
        const height = data[line + i];
        if (height < NODATA_LIMIT) continue;
        sum[columnOf[i]] += height;
        count[columnOf[i]]++;
      }
      if (from + j + 1 < tall && rowOf(from + j + 1) === row) continue;
      for (let i = 0; i < w; i++) if (count[i]) z[row * w + i] = sum[i] / count[i];
      sum.fill(0);
      count.fill(0);
    }
    await tell(1);
  }
  return { ...size, z, x0, y0 };
}

/** 切り抜き・ジオイド高の加算・WGS84 への変換を、裏側（Web Worker）で行う */
function convert(order, { onProgress, signal }) {
  const worker = new Worker(new URL('../analysis/ellipsoid-worker.js', import.meta.url), { type: 'module' });
  return new Promise((resolve, reject) => {
    signal.throwIfAborted();
    signal.addEventListener('abort', () => reject(signal.reason));
    worker.onerror = () => reject(new Problem('計算を始められませんでした。ページを再読み込みしてください。'));
    worker.onmessage = ({ data }) => {
      if (data.type === 'progress') onProgress(data.text, data.ratio);
      else if (data.type === 'done') resolve(data.made);
      else reject(new Problem(data.message));
    };
    worker.postMessage(order, [order.grid.z.buffer]);
  }).finally(() => worker.terminate());
}

/** 進み具合の、from〜to の分を受け持つもの */
const stage = ({ onProgress, signal }, from, to) => ({ signal, onProgress: (text, ratio) => onProgress(text, from + (to - from) * ratio) });

export const terrainDsm = {
  id: 'terrainDsm', menu: 'raster', group: 'ラスタ変換', label: '地形フォロー用 DSM 変換（楕円体高化）', icon: 'convert', words: 'ドローン DJI Pilot 2 ジオイド高 WGS84 EPSG:4326 GeoTIFF 切り抜き',
  hint: 'DSM を切り抜き、ジオイド高を足して、DJI Pilot 2 の地形フォロー飛行で使える GeoTIFF（WGS84）に書き出します', isExport: true,
  parameters: [
    { id: 'dsm', type: 'source', label: '入力 DSM', items: heightItems, file: 'heights' },
    { id: 'epsg', type: 'crs', label: '座標系', of: 'dsm' },
    { id: 'range', type: 'source', label: '切り抜く範囲', items: polygonItems, file: 'areas', none: '切り抜かない（DSM 全体）', info: ['切り抜く範囲', '飛行範囲のポリゴンを選ぶと、その外周にバッファを加えた形で切り抜きます。', '書き出す GeoTIFF は四角形で、切り抜いた形の外側は「値なし」（−9999）になります。'] },
    { id: 'margin', type: 'number', label: 'バッファ：外側へ広げる幅（m）', value: 50, forgets: true, min: 0, max: 1000, choices: [0, 30, 50, 100], unit: 'm', usable: ({ range }) => !!range,
      info: ['バッファ', '切り抜く範囲を、外側へ広げる幅です。ドローンは範囲の外側でも旋回するので、その分を広く取ります。0 にすると、範囲ぴったりになります。'] },
    { id: 'geoid', type: 'number', label: 'ジオイド高（m）', value: null, forgets: true, min: -100, max: 100, example: '例：37.1234', recall: ({ dsm }) => (dsm && known.get(dsm.layers[0])) ?? null,
      beside: () => h('a.link-button', { href: GEOID_PAGE, target: '_blank', rel: 'noopener' }, '国土地理院で調べる'), below: geoidNotes,
      info: ['ジオイド高', 'DSM の標高 ＋ ジオイド高 ＝ 楕円体高。', 'ドローンは、衛星測位の高さ（楕円体高）で飛びます。DSM の標高は平均海面からの高さなので、その差（ジオイド高）を、全体に一律で足します。',
        '「国土地理院で調べる」で開くページに、下の緯度・経度を入れると分かります（入力単位は、十進法度単位）。'] },
    { id: 'cell', type: 'choice', label: '出力解像度', value: 0, forgets: true, below: sizeNote, info: ['出力解像度', '粗くすると、ファイルが小さくなります（2 倍粗くすると、約 4 分の 1）。値は、その中に入るセルの平均になります。'],
      options({ dsm }) {
        const own = dsm && Math.max(finestOf(dsm.layers).rx, finestOf(dsm.layers).ry);
        return [[0, `元の解像度を維持${own ? `（${short(own)} m）` : ''}`], ...CELLS.filter((size) => !own || size > own * 1.001).map((size) => [size, `${size} m`])];
      } },
    { id: 'name', type: 'name', label: 'ファイル名', value: ({ dsm }) => (dsm ? `${dsm.name}_DJI_WGS84` : '') },
  ],
  check(values) {
    const { dsm, epsg, range } = values, plan = planOf(values), [own] = range?.layers ?? [];
    return (own?.epsg && !isPlane(own.epsg) && own.sourceExtent && placeProblem(own.sourceExtent, own.epsg)) || placeProblem(frameOf(dsm.layers), epsg) || (areaOf(plan.box) ? '' : '切り抜く範囲に、DSM がありません。')
      || (countOf(plan) > MOST_CELLS ? `広すぎます（約 ${num(countOf(plan) / 1e4)} 万セル）。「出力解像度」を粗くするか、切り抜く範囲を小さくしてください。` : '');
  },
  single: () => ['GeoTIFF', '.tif'],
  async run(values, progress) {
    const { dsm: { layers }, epsg, margin, geoid } = values, { rings, box, cell } = planOf(values);
    known.set(layers[0], geoid);
    const grid = await gather(layers, box, cell, stage(progress, 0, 0.25)), { low, high, lacking, ...made } = await convert({ grid, epsg, rings, margin, geoid, noData: NO_VALUE }, stage(progress, 0.25, 0.7));
    const file = await writeGeoTiff({ ...made, epsg: 4326, noData: NO_VALUE }, stage(progress, 0.7, 1));
    return {
      sets: [{ files: { tif: file } }], summary: `${bytes(file.size)}・${num(made.w)} × ${num(made.h)} セル・楕円体高 ${num(low, 1)}〜${num(high, 1)} m${lacking ? `・範囲の約 ${num(Math.max(1, lacking * 100))}% は DSM なし` : ''}`,
      warning: file.size > HEAVY && ['ファイルが大きめです', `DJI Pilot 2 では、約 ${HEAVY / 1048576} MB を超えると、読み込めないことがあります。「出力解像度」を粗くするか、切り抜く範囲を小さくしてください。`],
    };
  },
};
