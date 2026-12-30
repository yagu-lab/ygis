/** 計測の値を、表の1行ずつの文字にする。並びは、どこでも「水平」が先、「斜」が後 */
import { num } from '../core/format.js';

export const meters = (value) => (value === null ? '—' : `${num(value, 2)} m`);
const slopeText = (grade) => (grade ? `${num(grade.degree, 1)}°（${num(grade.percent, 1)}%）` : '—');
export const degrees = (value) => (value === null ? '—' : `${num(value, 1)}°`);
const areaText = (value) => (value === null ? '—' : `${num(value, 1)} ㎡（${num(value / 1e4, 4)} ha）`);
const signed = (value) => (value === null ? '—' : `${value > 0 ? '+' : ''}${num(value, 2)} m`);
const more = (value, base) => (value === null || !base ? '' : `　水平より +${num((value / base - 1) * 100, 1)}%`);

/** 計測結果（measure.js）のすべての値 → [[名前, 文字]] */
export function resultRows(m) {
  if (m.kind === 'line') {
    return [
      ['水平距離', meters(m.horizontal)], ['斜距離', `${meters(m.slope)}${more(m.slope, m.horizontal)}`],
      ['始点の標高', meters(m.start)], ['終点の標高', meters(m.end)], ['高低差', signed(m.rise)],
      ['平均勾配', slopeText(m.average)], ['最大勾配', slopeText(m.steepest)],
    ];
  }
  if (m.kind === 'polygon') {
    return [
      ['水平面積', areaText(m.horizontal)], ['斜面積', `${areaText(m.slope)}${more(m.slope, m.horizontal)}`],
      ['水平周囲長', meters(m.perimeter.horizontal)], ['斜周囲長', `${meters(m.perimeter.slope)}${more(m.perimeter.slope, m.perimeter.horizontal)}`],
      ['平均傾斜', degrees(m.average)],
    ];
  }
  return [['標高', meters(m.elevation)], ['傾斜', degrees(m.slope)]];
}

const BRIEF = { line: ['水平距離', '斜距離', '高低差', '平均勾配'], polygon: ['水平面積', '斜面積', '水平周囲長', '斜周囲長'], point: ['標高', '傾斜'] };

/** 描いている間に、地図の上の小窓に出す主な値 */
export const summaryRows = (result) => resultRows(result).filter(([name]) => BRIEF[result.kind].includes(name));
