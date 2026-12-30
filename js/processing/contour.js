/** 等高線の抽出：DEM・DSM から、等高線のシェイプファイルを作る */
import { num, short } from '../core/format.js';
import { Problem } from '../core/problem.js';
import { NODATA_LIMIT } from '../io/dem-format.js';
import { hasHeights } from '../layers/dem-layer.js';
import { fieldNameProblem } from '../ui/edit-dialogs.js';

const COLOR = '#8a5a2b', MAJOR_EVERY = 5;       // 計曲線は5本ごと（国土地理院の地形図と同じ）
const PROBES = 4e5;                             // 点の数を見積もるときに調べる升目の数
const LIMIT = 4e6;                              // 点の数の上限

const cellOf = (dem) => Math.max(dem.rx, dem.ry);

/** できあがる点の数の見込み：升目の辺を等高線が横切る回数を、間引いて数える */
function estimate({ dem, interval, level }) {
  const { data, w, h } = dem.tables[level], step = Math.max(1, Math.floor(w * h / PROBES));
  let crossings = 0, seen = 0;
  for (let k = 0; k < w * (h - 1); k += step) {
    seen++;
    if (k % w === w - 1) continue;
    const z = data[k], right = data[k + 1], below = data[k + w];
    if (Math.min(z, right, below) < NODATA_LIMIT) continue;
    const n = Math.floor(z / interval);
    crossings += Math.abs(Math.floor(right / interval) - n) + Math.abs(Math.floor(below / interval) - n);
  }
  return crossings / Math.max(1, seen) * w * (h - 1);
}

/** 裏側に渡すための写し */
function copyOf(data) {
  try {
    return data.slice();
  } catch (error) {
    throw new Problem('メモリが足りません。「なめらかさ」を粗くしてください。', { cause: error });
  }
}

/** 計算を裏側（Web Worker）で行う → { files, count, points } */
function compute({ dem, level, interval, field, thin }, { onProgress, signal }) {
  const table = dem.tables[level], data = copyOf(table.data), { scale } = table, tolerance = thin ? cellOf(dem) * scale / 10 : 0;
  const worker = new Worker(new URL('../analysis/contour-worker.js', import.meta.url), { type: 'module' });
  return new Promise((resolve, reject) => {
    signal.addEventListener('abort', () => reject(signal.reason));
    worker.onerror = () => reject(new Problem('計算を始められませんでした。ページを再読み込みしてください。'));
    worker.onmessage = ({ data: answer }) => {
      if (answer.type === 'progress') onProgress('等高線を作っています', answer.ratio);
      else if (answer.type === 'done') resolve(answer);
      else reject(new Problem(answer.message));
    };
    worker.postMessage({ data, w: table.w, h: table.h, x0: dem.x0, y0: dem.y0, rx: dem.rx * scale, ry: dem.ry * scale, interval, field, tolerance, epsg: dem.epsg }, [data.buffer]);
  }).finally(() => worker.terminate());
}

export const contour = {
  id: 'contour', menu: 'raster', group: 'ラスタ解析', label: '等高線の抽出', icon: 'contour', words: 'コンター 標高線',
  hint: 'DEM から等高線のシェイプファイルを作り、レイヤに追加します',
  obstacle: (project) => (project.layers.some(hasHeights) ? '' : 'DEM が必要です'),
  parameters: [
    { id: 'dem', type: 'layer', label: 'もとにする DEM', accepts: hasHeights, prefer: (project) => project.ground[0] },
    { id: 'interval', type: 'number', label: '等高線の間隔（m）', value: 1, min: 0.05, max: 1000, choices: [0.5, 1, 2, 5, 10], unit: 'm' },
    { id: 'field', type: 'text', label: '標高のフィールド名', value: 'ELEV' },
    { id: 'level', type: 'choice', label: 'なめらかさ', value: 0, options: ({ dem }) => dem.tables.slice(0, -1).slice(0, 4)
      .map(({ scale }, k) => [k, k ? `${short(cellOf(dem) * scale)} m に平均（なめらか）` : `DEM のまま（${short(cellOf(dem))} m）`]) },
    { id: 'thin', type: 'check', label: ({ dem, level }) => `点を減らす（線のずれ ${num(cellOf(dem) * dem.tables[level].scale * 10)} cm 以内）`, value: true },
    { id: 'name', type: 'name', label: '名前', value: ({ dem, interval }) => `${dem.name}_等高線${short(interval || 0)}m` },
  ],
  note(values) {
    const count = estimate(values);
    return `点の数：約 ${count >= 1e4 ? `${num(count / 1e4, 1)} 万` : `${num(Math.ceil(count / 100) * 100)} `}個`;
  },
  check(values) {
    const count = estimate(values);
    return fieldNameProblem(values.field, []) || (count > LIMIT ? `点が多すぎます（約 ${num(count / 1e4)} 万個）。間隔を広げるか、「なめらかさ」を粗くしてください。` : '');
  },
  async run(values, progress) {
    progress.onProgress('標高を調べています', 0.05);
    const { files, count, points } = await compute(values, progress), { interval, field } = values;
    return { sets: [{ files, style: { color: COLOR, width: 1, majorField: field, majorStep: +(interval * MAJOR_EVERY).toFixed(6) } }], summary: `${num(count)} 本・${num(points)} 点` };
  },
};
