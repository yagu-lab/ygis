/**
 * 水流・集水域解析の結果を、レイヤにするツール（js/app/run-tool.js の runTool で動かす。書き方は js/processing/index.js）：谷線（流路網）・集水域・流出口。
 *  設定（DEM・解析範囲・谷線とみなす面積・流量の計算など）は、「水流・集水域解析」パネルで決めたものを使い、ここでは、名前とファイル形式だけを尋ねる。
 */
import { num, short } from '../core/format.js';
import { Problem } from '../core/problem.js';
import { shortName } from '../io/dbf.js';
import { encodeLayer } from '../io/export-layer.js';
import { paletteClasses } from '../map/color-ramps.js';

const MOST_LINES = 1e5;                          // 1度に作る谷線の数の上限
const RATIONAL = 360;                            // 合理式：最大流量 m³/s ＝ 流出係数 × 雨の強さ mm/h × 集水面積 ha ÷ 360

/** 属性の一覧 [[名前, 小数のけた数（文字なら null）, 値を読む関数, 意味（ⓘ に出す）]] */
const LINK_FIELDS = [
  ['次数', 0, ({ order }) => order, '谷の大きさの番号。源頭が 1 で、同じ番号の谷が合流すると 1つ上がる'],
  ['集水面積_ha', 4, ({ area }) => area / 1e4, '下流の端に水が集まる面積'],
  ['集水面積_m2', 2, ({ area }) => area, '同じ面積（㎡）'],
  ['延長_m', 1, ({ length }) => length, '長さ（水平距離）'],
  ['上端標高_m', 2, ({ top }) => top, '上流の端の標高'],
  ['下端標高_m', 2, ({ bottom }) => bottom, '下流の端の標高'],
  ['平均勾配_deg', 1, ({ length, top, bottom }) => Math.atan((top - bottom) / length) * 180 / Math.PI, '上端から下端までの傾き（度）'],
];
const BASIN_FIELDS = [
  ['集水面積_m2', 2, ({ area }) => area, '水が集まる面積（㎡）'],
  ['集水面積_ha', 4, ({ area }) => area / 1e4, '同じ面積（ha）'],
  ['最高標高_m', 2, ({ highest }) => highest, '集水域の中で、いちばん高い所'],
  ['流出口標高_m', 2, ({ lowest }) => lowest, '水が集まる地点の標高'],
  ['比高差_m', 2, ({ highest, lowest }) => highest - lowest, '最高標高と流出口標高の差'],
  ['平均傾斜_deg', 1, ({ slope }) => slope, '集水域の斜面の傾き（度）'],
  ['最遠流路長_m', 1, ({ longest }) => longest, 'いちばん遠い所からの、流れに沿った水平距離'],
  ['スナップ距離_m', 1, ({ moved }) => moved, '元の地点から、近くの谷線へ自動で動かした距離'],
  ['DEM端', null, ({ isCut, isHoled }) => [isCut && 'あり', isHoled && '隙間'].filter(Boolean).join('・') || 'なし', '「あり」は、計算した範囲の端に掛かっていて、実際より小さいことがある。「隙間」は、DEM の値のない所に掛かっていて、実際と大きく違うことがある'],
];
const dischargeFields = ({ rain, runoff }) => [
  ['雨量強度_mmh', 1, () => rain, '「雨の強さ」に入れた値'],
  ['流出係数', 2, () => runoff, '「流出係数」に入れた値'],
  ['最大流量_m3s', 3, ({ area }) => dischargeOf(area, { rain, runoff }), '最大流量（ピーク流量）の目安（m³/s）'],
];

/** 集水域が、補えない広い隙間か穴に掛かっているときの、ひと言 */
export const HOLED = 'DEM の値のない所（隙間・穴）に掛かっています。集水面積が、実際と大きく違うことがあります。';
/** DEM の細い隙間を補ったときに、結果のまとめに添える文字 */
const bridgeNote = (count) => (count ? `・隙間 ${num(count)} セルを補間` : '');

/** ⓘ に出す、属性の説明 [[正式名称, シェイプファイルでの名前, 意味]] */
const notesOf = (specs) => specs.map(([name, , , meaning]) => [name, shortName(name), meaning]);
export const LINK_NOTES = notesOf(LINK_FIELDS), BASIN_NOTES = notesOf([...BASIN_FIELDS, ...dischargeFields({})]);

const AREA_NAMES = ['集水面積_ha', shortName('集水面積_ha')], areaIndex = ({ fields }) => fields.findIndex(({ name }) => AREA_NAMES.includes(name));
/** 「谷線を作成」で作ったレイヤか */
export const isValleys = (layer) => layer.type === 'vector' && layer.geometry === 'line' && layer.fields.some(({ name }) => name === '次数') && areaIndex(layer) >= 0;
/** 谷線のレイヤの、いちばん小さい集水面積 m²（ha の小数4けたに丸めてある分を、引いておく） */
export function leastOfValleys(layer) {
  const k = areaIndex(layer);
  return layer.features.reduce((least, { values }) => (values[k] > 0 ? Math.min(least, values[k] * 1e4 - 1) : least), Infinity);
}

/** 最大流量（ピーク流量）の目安 m³/s（合理式） */
export const dischargeOf = (area, { rain, runoff }) => runoff * rain * (area / 1e4) / RATIONAL;
/** 流量を求める設定が、そろっているか */
export const hasDischarge = ({ discharge, rain, runoff }) => discharge && rain > 0 && runoff > 0;

const FORMAT = { id: 'format', type: 'choice', label: 'ファイル形式', value: 'shp', forgets: true, options: () => [['shp', 'シェイプファイル'], ['geojson', 'GeoJSON']] };

/** まだ使っていない名前 */
function freshName({ layers }, base) {
  const used = new Set(layers.map(({ name }) => name));
  for (let k = 2, name = base; ; k++) { if (!used.has(name)) return name; name = `${base}_${k}`; }
}

/** 小数 digits 桁に丸めた数（0.87625 が、計算機の中の端数のせいで 0.8762 に下がらないよう、けたをそろえてから丸める） */
const rounded = (value, digits) => (value === null || !Number.isFinite(value) ? null : Math.round(+(value * 10 ** digits).toPrecision(12)) / 10 ** digits);
const fieldOf = ([name, digits]) => ({ name, type: digits === null ? 'C' : 'N', length: 0, decimals: digits ?? 0 });
const readAll = (specs, item) => specs.map(([, digits, read]) => (digits === null ? read(item) : rounded(read(item), digits)));

/** 書き出す1組。look(名前 → 書き出したあとのフィールド名)：加えるレイヤの見た目 */
function setOf({ name, format, suffix = '' }, { geometry, fields, shapes, rows, epsg }, look) {
  const { files, renamed, cut } = encodeLayer({ name: `${name}${suffix}`, format, geometry, fields, shapes, rows, epsg, encoding: 'utf-8' }), written = new Map(renamed);
  return { files, suffix, cut, style: look((field) => written.get(field) ?? field) };
}

// ---- 見た目 ----

const WATER = { line: '#1f5f9e', fill: '#8fb8de', text: '#123a63' };
const LABEL = { labels: true, labelColor: WATER.text, labelSize: 14, labelHaloWidth: 2 };

/** 谷線：次数が大きいほど、濃く、太く */
function streamLook(most) {
  if (most < 2) return () => ({ color: WATER.line, width: 1.5 });
  const limits = Array.from({ length: most - 1 }, (_, k) => k + 1);
  return (named) => ({ color: WATER.line, width: 1.5, topWidth: Math.min(5, 1.5 + most), graded: true, gradeField: named('次数'), palette: 'water', reversed: false, unit: '', decimals: 0,
    classes: { ...paletteClasses('water', { limits }), labels: [...limits, most].map((order) => `${order} 次`) } });
}
const basinLook = (named) => ({ color: WATER.line, width: 2, fill: true, fillColor: WATER.fill, fillOpacity: 0.35, ...LABEL, labelField: named('集水面積_ha'), labelDecimals: 2, labelUnit: 'ha' });
const outletLook = () => ({ color: '#ffffff', width: 1.5, fill: true, fillColor: WATER.line, fillOpacity: 1, size: 10 });

// ---- ツール ----

/** 谷線を作る */
export const streamsTool = (hydrology, project) => ({
  id: 'streams', label: '谷線を作成',
  parameters: [{ id: 'name', type: 'name', label: '名前', value: () => freshName(project, `${hydrology.source.name}_谷線`) }, FORMAT],
  async run(values, progress) {
    const { least } = hydrology.settings, { links, bridged } = await hydrology.ask('streams', { least: least * 1e4 }, progress);
    if (!links.length) throw new Problem(`${hydrology.range.spec ? '解析範囲に、' : ''}集水面積が ${short(least)} ha 以上の谷線はありません。面積を小さくしてください。`);
    if (links.length > MOST_LINES) throw new Problem(`谷線が多すぎます（${num(links.length)} 本）。面積を大きくしてください。`);
    const most = links.reduce((max, { order }) => Math.max(max, order), 1), rows = links.map((link, i) => [i + 1, ...readAll(LINK_FIELDS, link)]);
    const made = { geometry: 'line', epsg: project.epsg, fields: [{ name: 'ID', type: 'N', length: 10, decimals: 0 }, ...LINK_FIELDS.map(fieldOf)], shapes: links.map(({ line }) => [line]), rows };
    return { sets: [{ ...setOf(values, made, streamLook(most)), expanded: most > 1 }], summary: `${num(links.length)} 本・延長 ${num(links.reduce((sum, { length }) => sum + length, 0))} m${bridgeNote(bridged)}` };
  },
});

/** 集水域を、地点ごとに1つの面にする。origins = [{ values }]：もとの点の属性（fields の並び）、under：もとの点のレイヤ（面が点を隠さないよう、そのすぐ下に加える） */
function basinSets(values, basins, { fields, origins, under = null }, { settings }, epsg) {
  const specs = [...BASIN_FIELDS, ...(hasDischarge(settings) ? dischargeFields(settings) : [])], added = new Set(specs.map(([name]) => name));
  const kept = fields.map((field, k) => ({ field, k })).filter(({ field }) => !added.has(field.name));                   // 同じ名前のフィールドは、計算した値に置きかえる
  const hasId = fields.some(({ name }) => name.toUpperCase() === 'ID');
  const all = [...(hasId ? [] : [{ name: 'ID', type: 'N', length: 10, decimals: 0 }]), ...kept.map(({ field }) => field), ...specs.map(fieldOf)];
  const rows = basins.map((basin, i) => [...(hasId ? [] : [i + 1]), ...kept.map(({ k }) => origins[i].values[k] ?? null), ...readAll(specs, basin)]);
  const area = { geometry: 'polygon', epsg, fields: all, rows, shapes: basins.map(({ rings }) => [rings]) };
  return [{ ...setOf(values, area, basinLook), under }, ...(values.outlets ? [setOf({ ...values, suffix: '_流出口' }, { ...area, geometry: 'point', shapes: basins.map(({ place }) => [place]) }, outletLook)] : [])];
}

const basinParameters = (project, base, outlets) => [{ id: 'name', type: 'name', label: '名前', value: () => freshName(project, base) }, FORMAT, { id: 'outlets', type: 'check', label: '流出口の点も、レイヤにする', value: outlets }];
/** 結果のお知らせ { summary, warning }。left：標高がないか、解析範囲の外で、求められなかった点の数 */
function outcomeOf(basins, { isCut: isInRange }, left = 0) {
  const cut = basins.filter(({ isCut }) => isCut).length, holed = basins.filter(({ isHoled }) => isHoled).length;
  return {
    summary: `${num(basins.length)} か所${cut ? `（${isInRange ? '解析範囲' : 'DEM '}の端に掛かる所 ${num(cut)}）` : ''}${left ? `・範囲外の点 ${num(left)}` : ''}${bridgeNote(Math.max(...basins.map(({ bridged }) => bridged)))}`,
    warning: holed > 0 && ['集水面積が違うことがあります', `${num(holed)} か所が、${HOLED}属性の「DEM端」が「隙間」の地点です。細長い隙間は、「新規ラスタモザイク」で補えます。`],
  };
}

/** 地図のクリックで求めた集水域 basins を、レイヤにする */
export const keepTool = (hydrology, project, basins) => ({
  id: 'basins', label: '集水域を保存', parameters: basinParameters(project, '集水域', true),
  run: async (values) => ({ sets: basinSets(values, basins, { fields: [], origins: basins.map(() => ({ values: [] })) }, hydrology, project.epsg), ...outcomeOf(basins, hydrology) }),
});

/** 点のレイヤ layer の、すべての点の集水域を作る。もとの点の属性は、そのまま引き継ぐ。地物を選んであれば、選んだ点だけにもできる */
export function batchTool(hydrology, project, layer, selection) {
  const chosen = selection.layer?.data === layer.data ? selection.features : new Set(), isPart = chosen.size > 0 && chosen.size < layer.features.length;
  const [name, ...others] = basinParameters(project, `${layer.name}_集水域`, false);
  return {
    id: 'batch', label: '集水域を一括で作成',
    parameters: [name, ...(isPart ? [{ id: 'part', type: 'check', label: `選択した地物だけ（${num(chosen.size)} 点）`, value: true }] : []), ...others],
    async run(values, progress) {
      const points = layer.features.filter((feature) => !values.part || chosen.has(feature)).flatMap((feature) => (feature.shape ?? []).map((point) => ({ feature, point })));
      if (!points.length) throw new Problem(`「${layer.name}」には、点がありません。`);
      const found = await hydrology.ask('basins', { spots: hydrology.aim(points.map(({ point }) => point)) }, progress), inside = points.flatMap(({ feature }, i) => (found[i] ? [{ feature, basin: found[i] }] : []));
      if (!inside.length) throw new Problem(`${hydrology.range.spec ? '解析範囲' : 'DEM の範囲'}に、点がありません。`);
      const basins = inside.map(({ basin }) => basin);
      return { sets: basinSets(values, basins, { fields: layer.fields, origins: inside.map(({ feature }) => feature), under: layer }, hydrology, project.epsg), ...outcomeOf(basins, hydrology, points.length - inside.length) };
    },
  };
}
