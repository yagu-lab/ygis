/** 新規ラスタモザイク：図郭ごとに分かれたラスタを、つなぎ目の細い隙間を補いながら、1枚に結合する */
import { areaOf, frameOf as sharedOf, gridAround } from '../analysis/mosaic.js';
import { boxOf } from '../analysis/resample.js';
import { getCrs, isGeographic } from '../core/crs.js';
import { num, short } from '../core/format.js';
import { growBox } from '../core/geometry.js';
import { Problem } from '../core/problem.js';
import { RASTER_KINDS } from '../layers/dem-layer.js';
import { placeProblem } from './areas.js';
import { crsOf, DIFFERENT, frameOf, gridOf, isNumbers, isSmoothData, madeText, makeRaster, NUMBERS, outputOf, outsideOf, rasterItems, sizeProblem, sizeText, unknownCrs } from './raster-job.js';

const SAME_CELL = 1e-3;                          // メッシュの大きさの違いが、この割合より小さければ、同じとみなす
const MOST_SHARED = 0.3;                         // 狭い方の広さのうち、これより多く重なっていれば、同じ場所の別のデータとみなす
const WIDEST = 100;                              // 補える隙間の幅の上限（セル）
const canJoin = (raster) => isNumbers(raster) || raster.grid.gray;
const isByte = (raster) => outputOf(raster, false).type === 'Byte';
const cellText = ({ epsg, grid }) => (isGeographic(epsg) ? '' : `${short(grid.rx)} m・`);

/** 種類 → 短い名前（DEM・DSM など） */
const shortKind = (kind) => RASTER_KINDS[kind].replace(/（.+/, '');
/** 一覧のラスタの種類（重なりを除く。名前から分からないものは含まない） */
const kindsOf = ({ layers }) => [...new Set(layers.map((raster) => raster.kind ?? (raster.grid.photo ? 'other' : null)).filter(Boolean))];

/** 2つのラスタが、図郭どうしのつなぎ目より広く重なっているか（結合したものと、そのもとなど） */
const isCovered = (a, b) => areaOf(sharedOf([a], b.extent)) > MOST_SHARED * Math.min(areaOf(a.extent), areaOf(b.extent));

/** 初めから一覧に入れておくもの：2つ以上選んであれば、それ。なければ、選択中のラスタと同じ種類で、互いにほとんど重ならないもの */
function starts(project) {
  const all = rasterItems(canJoin)(project).map(({ layers: [layer] }) => layer), picked = all.filter((layer) => project.picked.includes(layer)), [first = all[0]] = picked;
  if (picked.length > 1) return picked;
  const chosen = first ? [first] : [];
  for (const layer of all) if (layer.kind === first.kind && !chosen.some((each) => isCovered(each, layer))) chosen.push(layer);
  return all.filter((layer) => chosen.includes(layer));
}

/** 1枚目に合わせられるか → { text（説明）, trouble（合わせられない理由）, isApart（座標系が違い、配置図に並べられないか） } */
function stateOf(raster, all) {
  const [first] = all, known = all.find(({ epsg }) => epsg)?.epsg, isApart = !!raster.epsg && raster.epsg !== known, isSame = ['rx', 'ry'].every((side) => Math.abs(raster.grid[side] / first.grid[side] - 1) < SAME_CELL);
  const trouble = !canJoin(raster) ? '色つきの写真は、結合できません。' : isApart ? DIFFERENT
    : !isSame ? `メッシュの大きさが、1枚目（${short(first.grid.rx)} m）と違います。先に「ラスタ投影変換」で、セルの大きさをそろえてください。` : '';
  return { text: `${cellText(raster)}${raster.epsg ? getCrs(raster.epsg).short : '座標系の情報なし'}`, trouble, isApart };
}

/** 1枚目の升目に合わせた、すべてを囲む升目と、型 */
function planOf({ rasters: { layers }, epsg }) {
  const box = growBox(layers.map(frameOf).flatMap(([west, south, east, north]) => [[west, south], [east, north]])), { x0, y0, rx, ry, w, h } = gridAround(gridOf(layers[0]), box);
  return { x0, y0, rx, ry, w, h, epsg: crsOf({ layers }, epsg), ...(layers.every(isByte) ? outputOf(layers[0], false) : NUMBERS) };
}

const tooWide = (out) => sizeProblem(out, '離れたファイルが混ざっていないか、配置図で確かめてください。広い範囲は、いくつかに分けて結合してください。');

/** 結合する前に、隙間を調べる（js/ui/raster-fields.js の gapMap の inspect） */
async function inspect(values, bins, progress) {
  const { rasters: { layers } } = values, out = planOf(values), trouble = tooWide(out);
  if (trouble) throw new Problem(trouble);
  const { size, ...found } = await makeRaster('gaps', layers, out.epsg, { out, bins, widest: WIDEST }, progress, false);
  return { ...found, x0: out.x0, y0: out.y0, bin: [out.rx * size, out.ry * size] };
}

export const rasterMosaic = {
  id: 'rasterMosaic', menu: 'raster', group: 'ラスタ管理', label: '新規ラスタモザイク', icon: 'mosaic', words: '結合 つなげる 合成 マージ 図郭 メッシュ 隙間 穴埋め 補間 merge mosaic gdal_merge fillnodata',
  hint: '図郭ごとに分かれた DEM・DSM・陰影図などを、つなぎ目の隙間を補いながら、1枚に結合します',
  parameters: [
    { id: 'rasters', type: 'rasters', label: '入力レイヤ', items: rasterItems(canJoin), file: 'rasters', starts, stateOf,
      info: ['入力レイヤ', '同じ座標系で、同じメッシュの大きさのラスタをつなげます。重なる所では、上にあるものの値を使います。行のドラッグで、並べ替えられます。', '結合したものは新しいファイルになり、元のファイルは変わりません。'] },
    unknownCrs('rasters'),
    { id: 'kind', type: 'choice', label: '種類', value: '', forgets: true, info: ['種類', '結合したラスタを、地図でどう扱うかを決めます。DEM は、3D と計測の地面になります。'],
      options({ rasters }) { const [kind, ...others] = rasters ? kindsOf(rasters) : []; return [['', `自動${kind && !others.length ? `（${shortKind(kind)}）` : ''}`], ...Object.entries(RASTER_KINDS)]; } },
    { id: 'gap', type: 'gaps', label: '補う隙間の幅（セル）', of: 'rasters', stateOf, inspect, value: 10, min: 0, max: WIDEST, choices: [0, 2, 5, 10, 20, 50], unit: 'セル',
      info: ['隙間の補間', 'つなぎ目などの、データのない細い隙間を、まわりの値から計算して埋めます。両側にデータがある、この幅までの隙間だけを補うので、外側に広がることはありません。', '0 にすると、補いません。', '「隙間を調べる」を押すと、隙間のある所と幅が分かります。池や、データの欠けた穴も、この幅までなら補います。'] },
    { id: 'name', type: 'name', label: '名前', value: ({ rasters }) => (rasters ? `${rasters.name}_mos` : '') },
  ],
  note(values, project) {
    const { rasters: { layers } } = values, out = planOf(values);
    return [`できあがり：${num(layers.length)} 枚を結合・${sizeText(out)}`, outsideOf(out.epsg, project)].filter(Boolean).join('\n');
  },
  check(values) {
    const { rasters, kind, gap } = values, kinds = kindsOf(rasters), out = planOf(values);
    if (rasters.layers.length < 2 && !gap) return '2枚以上のラスタを追加してください。';
    if (!Number.isInteger(gap)) return '「補う隙間の幅」は、整数で入れてください。';
    if (!kind && kinds.length > 1) return `種類の違うラスタ（${kinds.map(shortKind).join('・')}）が混ざっています。一覧から外すか、「種類」を選んでください。`;
    return placeProblem(boxOf(out), out.epsg) || tooWide(out);
  },
  isExport: ({ rasters, epsg }, project) => !!rasters && !!outsideOf(crsOf(rasters, epsg), project),
  async run(values, progress) {
    const { rasters: { layers }, gap, kind } = values, out = planOf(values), [first] = layers, style = first.type === 'dem' && first.kind === 'slope' ? { unit: first.style.unit, classes: first.style.classes } : undefined;
    const { file, filled } = await makeRaster('mosaic', layers, out.epsg, { out, gap, isSmooth: out.type !== 'Byte' && layers.every(isSmoothData) }, progress, false);
    return { sets: [{ files: { tif: file }, kind: kind || kindsOf(values.rasters)[0], ...(!kind && style && { style }) }], summary: `${num(layers.length)} 枚・${madeText(file, out)}${gap ? `・隙間 ${num(filled)} セルを補間` : ''}` };
  },
};
