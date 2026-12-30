/** 「パーツ一覧」パネル：印刷レイアウトのパーツの、重なりの順。上の行ほど手前。行を選ぶと、用紙のパーツも選ばれる */
import { num } from '../core/format.js';
import { PARTS } from '../sheet/sheet.js';
import { h } from './dom.js';
import { button } from './form-parts.js';
import { icon } from './icons.js';
import { sortList } from './sort-list.js';

/** 名前だけでは見分けにくいパーツに、添える文字 */
const DETAILS = { map: ({ center, scale }) => (center ? `1:${num(scale)}` : ''), text: ({ text }) => text.replace(/\s+/g, ' '), legend: ({ title }) => title };

/** sheet：用紙の中身 */
export function buildPartsPanel(sheet) {
  const list = sortList('ul.part-rows', 'パーツ一覧', { onMove: (ids) => sheet.arrange(ids), onChoose: (id) => sheet.select(sheet.find(id)) });
  const raise = (label, step) => [button(label, () => sheet.raise(sheet.selected, step)), step];
  const raises = [raise('↑ 前面へ', 1), raise('↓ 背面へ', -1), raise('最前面へ', Infinity), raise('最背面へ', -Infinity)];
  const remove = button('削除', () => sheet.remove(sheet.selected));
  let shown = '';

  const show = () => {
    const { selected } = sheet, rows = sheet.parts.toReversed().map((part) => [part.id, part.type, sheet.nameOf(part), DETAILS[part.type]?.(part) ?? '']), now = JSON.stringify(rows);
    if (now !== shown) {
      shown = now;
      list.show(rows.map(([key, type, name, detail]) => ({ key, title: detail ? `${name}\n${detail}` : name, cells: [icon(PARTS[type].icon), h('span.sort-name', {}, name, detail && h('small', {}, detail))] })));
    }
    list.choose(selected?.id);
    raises.forEach(([node, step]) => { node.disabled = !sheet.canRaise(selected, step); });
    remove.disabled = !selected;
  };
  sheet.on('change', show);
  sheet.on('select', show);
  show();
  return h('div.parts-panel', {}, h('div.buttons', {}, raises.map(([node]) => node), remove), list.node);
}
