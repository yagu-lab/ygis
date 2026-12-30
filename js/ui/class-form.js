/** 階級（境界の値と色）の設定欄の部品：ラスタの「階級区分」と、点・線・面の「段階」で共通に使う（updates・set は form-parts.js と同じ） */
import { clamp } from '../core/format.js';
import { MOST_DECIMALS, UNIT_LENGTH } from '../layers/dem-layer.js';
import { decimalsOf, FEWEST_CLASSES, limitText, MOST_CLASSES, PRESETS, RAMPS, withLimit } from '../map/color-ramps.js';
import { colorField } from './color-field.js';
import { option } from './dialog.js';
import { h } from './dom.js';
import { info } from './info.js';

export const NUMBER_NOTE = '値の書き方だけが変わり、色の境界は変わりません。小数桁数を空にすると、自動になります。';

const optionsOf = (table) => Object.entries(table).map(([id, { label }]) => option(id, label));
/** 色のもとの選択肢 */
export const rampOptions = () => optionsOf(RAMPS);
export const presetOptions = () => optionsOf(PRESETS);

/** 値の書き方（単位と小数のけた数）の1行。出し方だけで、値そのものは変わらない。unit・decimals：設定の名前、automatic(スタイル)：自動のときに欄に出しておくけた数（なければ空）、notes：説明 */
export function numberFields(updates, style, set, notes, { unit = 'unit', decimals = 'decimals', automatic = decimalsOf } = {}) {
  const word = h('input', { type: 'text', maxLength: UNIT_LENGTH, oninput: () => set({ [unit]: word.value }) });
  const digits = h('input', { type: 'number', min: 0, max: MOST_DECIMALS, step: 1, title: `0〜${MOST_DECIMALS}`, placeholder: '自動',
    onclick: () => digits.select(),
    oninput: () => { if (digits.validity.valid && digits.value) set({ [decimals]: digits.valueAsNumber }); },
    onchange: () => { set({ [decimals]: digits.value ? clamp(Math.round(digits.valueAsNumber), 0, MOST_DECIMALS) : -1 }); } });      // 空にしたら、自動に戻す
  updates.push(() => {
    const shown = style[decimals] >= 0 ? style[decimals] : automatic(style);
    if (word.value !== style[unit]) word.value = style[unit];                                     // 同じなら書き直さない（文字を打つ位置が飛ばないように）
    if (digits.value !== String(shown)) digits.value = shown;
  });
  return h('div.number-row', {}, h('label', {}, '単位', word), h('label', {}, '小数桁数', digits), info('単位と小数桁数', ...notes));
}

/** 階級の数の1行。setCount(数)：分け直す、after：欄の後ろに置くもの */
export function classCount(updates, style, setCount, ...after) {
  const change = (number) => { if (number !== style.classes.colors.length) setCount(number); }, show = () => { count.value = style.classes.colors.length; };
  const count = h('input', { type: 'number', min: FEWEST_CLASSES, max: MOST_CLASSES, step: 1, title: `${FEWEST_CLASSES}〜${MOST_CLASSES}`,
    onclick: () => count.select(),                                                                       // 押してすぐ打てば、前の数と入れ替わる
    oninput: () => { if (count.validity.valid && count.value) change(count.valueAsNumber); },               // 入力の途中（12 と打つときの 1 など）では、まだ変えない
    onchange: () => { change(clamp(Math.round(count.valueAsNumber) || style.classes.colors.length, FEWEST_CLASSES, MOST_CLASSES)); show(); } });
  updates.push(show);
  return h('label.named-select.count-row', {}, '階級数', count, h('span.small', {}, after));
}

/**
 * 階級の一覧：1行に、色と、値の範囲。境界の値は、上の行の「〜まで」の欄で決め、最後の行だけは「〜より上」の欄で決める（1つ上の行と同じ値）。
 * 境界の値は、決めた小数のけた数で見せ、欄に入ったときだけ、丸める前の値を出す
 */
export function classList(updates, style, set) {
  const host = h('ul.class-list'), rows = [];
  const build = (count) => {
    rows.length = 0;
    for (let k = 0; k < count; k++) {
      const at = Math.min(k, count - 2), isLast = k === count - 1;
      const color = colorField(`${k + 1} 番目の階級の色`, (picked) => set({ classes: { ...style.classes, colors: style.classes.colors.with(k, picked) } }));
      const limit = h('input', { type: 'number', step: 'any', 'aria-label': `${k + 1} 番目の階級の境界の値`, onfocus: () => sync(), onblur: () => sync(), onchange: () => {
        if (Number.isFinite(limit.valueAsNumber)) set({ classes: withLimit(style.classes, at, limit.valueAsNumber) }); else sync();
      } });
      const from = h('span.class-from'), unit = h('span.class-unit');
      const node = h('li', {}, color.node, from, limit, unit);
      rows.push({ node, show({ limits, colors, labels }) {
        const wrong = at > 0 && limits[at] <= limits[at - 1], exact = String(limits[at]), text = limitText(style, limits[at]), shown = document.activeElement === limit ? exact : text;
        color.show(colors[k]);
        node.title = labels?.[k] ? `凡例の名前：${labels[k]}` : '';
        from.textContent = isLast ? '>' : k ? `${limitText(style, limits[k - 1])} -` : '<=';
        unit.textContent = unit.title = style.unit;
        if (limit.value !== shown) limit.value = shown;
        limit.setAttribute('aria-invalid', String(wrong));
        limit.title = wrong ? '上の階級の値より大きくしてください' : +text === limits[at] ? '' : `丸める前の値：${exact}`;
      } });
    }
    host.replaceChildren(...rows.map(({ node }) => node));
  };
  const sync = () => {
    const { classes } = style;
    if (rows.length !== classes.colors.length) build(classes.colors.length);      // 色を選んでいる途中の欄が消えないよう、数が変わったときだけ作り直す
    rows.forEach((row) => row.show(classes));
  };
  updates.push(sync);
  return host;
}
