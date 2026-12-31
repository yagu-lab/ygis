/** 解析・変換のツールの入力欄のうち、ラスタをいくつも使うもの：つなげるラスタの一覧と、ラスタ演算の式（書き方は、tool-dialog.js の説明にある） */
import { compileCells } from '../analysis/raster-formula.js';
import { growBox } from '../core/geometry.js';
import { uniqueNames } from '../io/columns.js';
import { option } from './dialog.js';
import { h } from './dom.js';
import { filePicker } from './file-picker.js';
import { icon } from './icons.js';
import { sortList } from './sort-list.js';

const MAP_WIDTH = 240, MAP_HEIGHT = 110, MAP_EDGE = 4;          // 配置図の大きさ px
const CHOSEN = '#2f73b7', TROUBLED = '#b3362b';

/** ラスタの並び方の略図。states：ラスタ → stateOf の結果。番号は、一覧の番号（座標系の違うものは、描かない） */
function layoutMap(chosen, states) {
  const rasters = chosen.filter((raster) => !states.get(raster).isApart), [west, south, east, north] = growBox(rasters.flatMap(({ extent: [a, b, c, d] }) => [[a, b], [c, d]])), scale = Math.min((MAP_WIDTH - 2 * MAP_EDGE) / (east - west), (MAP_HEIGHT - 2 * MAP_EDGE) / (north - south));
  const left = (MAP_WIDTH - (east - west) * scale) / 2, top = (MAP_HEIGHT - (north - south) * scale) / 2;
  const boxes = rasters.map((raster) => {
    const [a, b, c, d] = raster.extent, x = left + (a - west) * scale, y = top + (north - d) * scale, w = (c - a) * scale, tall = (d - b) * scale, color = states.get(raster).trouble ? TROUBLED : CHOSEN;
    return `<rect x="${x}" y="${y}" width="${w}" height="${tall}" fill="${color}" fill-opacity=".18" stroke="${color}"/><text x="${x + w / 2}" y="${y + tall / 2}" fill="${color}">${chosen.indexOf(raster) + 1}</text>`;
  });
  return `<svg viewBox="0 0 ${MAP_WIDTH} ${MAP_HEIGHT}" role="img" aria-label="配置図">${boxes.reverse().join('')}</svg>`;          // 上のものほど、手前に描く
}

/** 'rasters'：いくつものラスタの一覧。上のものほど優先 */
export function rasterList({ items, file, starts, stateOf }, { project, open, changed }) {
  const all = items(project).map(({ layers: [layer] }) => layer), map = h('div.raster-map');
  let chosen = starts(project), value = null;
  const change = (next) => {
    chosen = next;
    value = null;
    changed();
  };
  const list = sortList('ul.raster-list', 'つなげるラスタ', { onMove: change });
  const adder = h('select', { 'aria-label': 'レイヤから追加', onchange: () => change([...chosen, all[adder.value]]) }), files = filePicker({ file, text: 'ファイルを追加…', mixed: true }, { open, changed }, (layers) => { chosen = [...chosen, ...layers]; value = null; });
  const show = () => {
    const states = new Map(chosen.map((raster) => [raster, stateOf(raster, chosen)])), rest = all.filter((layer) => !chosen.includes(layer));
    list.show(chosen.map((raster, i) => {
      const { text, trouble } = states.get(raster);
      return { key: raster, title: raster.name, cells: [h('span.raster-number', {}, i + 1), h('span.sort-name', {}, raster.name), h('span.small', {}, text),
        h('button.tool.mini', { type: 'button', title: '一覧から外す', 'aria-label': `${raster.name} を一覧から外す`, onclick: () => change(chosen.filter((each) => each !== raster)) }, icon('close')), trouble && h('span.problem', {}, trouble)] };
    }));
    list.node.hidden = !chosen.length;
    map.hidden = chosen.length < 2;
    map.innerHTML = map.hidden ? '' : layoutMap(chosen, states);
    adder.replaceChildren(option('', rest.length || !all.length ? 'レイヤから追加…' : 'すべてのレイヤを追加済み', true), ...rest.map((layer) => option(all.indexOf(layer), layer.name)));
    adder.disabled = !rest.length;
  };
  return {
    input: adder, beside: files.button, above: list.node, below: [files.status, map], close: files.close,
    read: () => (chosen.length ? value ??= { name: chosen[0].name, layers: chosen } : null),
    sync: () => { if (!value) show(); },
    problem: () => files.problem() || (!chosen.length ? 'ラスタを追加してください。' : chosen.some((raster) => stateOf(raster, chosen).trouble) ? '赤い字のラスタは、いっしょに使えません。一覧から外してください。' : ''),
  };
}

const SIGNS = ['+', '-', '*', '/', '(', ')', '<', '>', '=', 'if( , , )', 'min( , )', 'max( , )'];

/** 'formula'：ラスタの式。ラスタや記号のボタンを押すと、カーソルの所に入る */
export function formulaBox({ items, file, start, key }, { project, open, changed }) {
  const input = h('textarea.formula', { rows: 2, spellcheck: false, autocomplete: 'off' }), names = h('div.formula-names'), told = h('span.small');
  let rasters = [], pattern, isTyped = false, value = null;           // isTyped：ひな型の式を、書き換えたか
  const put = (text) => {
    const at = text.indexOf('( ,'), { selectionStart } = input;
    input.setRangeText(text, selectionStart, input.selectionEnd, 'end');
    if (at >= 0) input.setSelectionRange(selectionStart + at + 1, selectionStart + at + 1);             // 関数は、かっこの中から書き始める
    input.focus();
    isTyped = true;
    value = null;
    changed();
  };
  /** 使えるラスタを加えて、名前のボタンを並べ直す。同じ名前のものは、番号を付けて見分ける */
  const add = (layers) => {
    const all = [...rasters.map(({ layer }) => layer), ...layers], own = uniqueNames(all.map(({ name }) => name.replaceAll('"', '')));
    rasters = all.map((layer, i) => ({ name: own[i], layer }));
    names.replaceChildren(...rasters.map(({ name }) => h('button', { type: 'button', title: `式に "${name}" を入れる`, onclick: () => put(`"${name}"`) }, name)));
    if (!isTyped) pattern = undefined;                                 // 加えたラスタの名前で、ひな型を入れ直す
    value = null;
  };
  add(items(project).map(({ layers: [layer] }) => layer));
  const files = filePicker({ file, mixed: true }, { open, changed }, add), signs = h('div.formula-signs', {}, SIGNS.map((sign) => h('button', { type: 'button', onclick: () => put(sign) }, sign.replace(/\(.+/, ''))));
  input.addEventListener('input', () => { isTyped = true; value = null; });
  const compute = () => {
    const text = input.value.trim(), given = rasters.map(({ name }) => name);
    if (!text) return { text, layers: [], names: [], trouble: '式を入れてください。' };
    try {
      const used = compileCells(text, given).used.map((at) => rasters[at]);
      return { text, layers: used.map(({ layer }) => layer), names: used.map(({ name }) => name), trouble: '' };
    } catch (error) {
      return { text, layers: [], names: [], trouble: error.message };
    }
  };
  return {
    input, above: [h('div.formula-rasters', {}, names, files.button), files.status, signs], below: told, close: files.close,
    read: () => value ??= compute(),
    sync(values) {
      if (key(values) !== pattern) {
        pattern = key(values);
        input.value = start(values, rasters);
        isTyped = false;
        value = null;
      }
      told.textContent = compute().trouble;
    },
    problem: ({ trouble }) => files.problem() || trouble,
  };
}
