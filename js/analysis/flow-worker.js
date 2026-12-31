/**
 * 水文解析を、画面とは別の所で行う Web Worker。用意（くぼ地埋め・流向・集水面積）を一度だけ行い、そのあとの注文には、その結果を使って答える。
 *  受け取る：{ id, type（下の JOBS の名前）, options }。注文は、届いた順に片づける
 *  返す　　：{ id, type: 'progress', text, ratio } → { id, type: 'done', value } か { id, type: 'error', message }
 */
import { explain, isMemoryError } from '../core/problem.js';
import { Watershed } from './watershed.js';

let ground = null;
const outletOf = ({ point, reach, least, onLine }) => ground.outletAt(point, reach, ground.cellsFor(least), onLine);

/** 注文ごとの仕事 (options, report(文字, 0〜1)) → { value, transfer（写さずに渡すもの。省ける） }。面積は m²、長さは m */
const JOBS = {
  /** grid：watershed.js の Watershed に渡すもの */
  prepare({ grid }, report) {
    ground = new Watershed(grid, report);
    return { value: null };
  },
  /** 解析範囲：このあとの注文には、面の集まり polygons の中だけで答える（null なら全体） */
  limit({ polygons }) {
    ground.limit(polygons);
    return { value: null };
  },
  /** 集水面積が least 以上の谷線 → { links: [{ line, order, area, length, top, bottom }], within（求めた範囲の面積）, bridged（DEM の細い隙間を補ったセルの数） } */
  streams({ least }) {
    const links = ground.streams(ground.cellsFor(least)).map(({ count, ...link }) => ({ ...link, area: count * ground.cellArea }));
    return { value: { links, within: ground.openArea(), bridged: ground.bridged } };
  },
  /** 地点の一覧 spots = [{ point, reach, least, onLine }]（Watershed の outletAt に渡すもの。least は面積）の1つ目の、流出口 { place（座標）, area（集水面積） }（標高のない所と、解析範囲の外は null） */
  spot({ spots: [spot] }) {
    const found = outletOf(spot);
    return { value: found && { place: ground.centerOf(found.cell), area: ground.count[found.cell] * ground.cellArea } };
  },
  /** 地点ごとの集水域 [{ rings, area, highest, lowest, slope, longest, isCut, isHoled, place（流出口の座標）, moved（地点から流出口までの距離）, bridged（DEM の細い隙間を補ったセルの数。どの地点も同じ） }]（標高のない所と、解析範囲の外は null） */
  basins({ spots }, report) {
    const { bridged } = ground;
    return { value: spots.map((spot, i) => {
      report(`集水域を調べています（${i + 1}/${spots.length}）`, i / spots.length);
      const found = outletOf(spot);
      if (!found) return null;
      const { count, ...basin } = ground.basin(found.cell);
      return { ...basin, area: count * ground.cellArea, place: ground.centerOf(found.cell), moved: found.moved, bridged };
    }) };
  },
  /** 粒を流すための表 { angle, level }（Watershed の field） */
  field(_, report) {
    const value = ground.field(report);
    return { value, transfer: [value.angle.buffer, value.level.buffer] };
  },
};

self.onmessage = ({ data: { id, type, options } }) => {
  try {
    const { value, transfer = [] } = JOBS[type](options, (text, ratio) => self.postMessage({ id, type: 'progress', text, ratio }));
    self.postMessage({ id, type: 'done', value }, transfer);
  } catch (error) {
    self.postMessage({ id, type: 'error', message: isMemoryError(error) ? 'メモリが足りません。「計算の細かさ」を粗くしてください。' : explain(error) });
  }
};
