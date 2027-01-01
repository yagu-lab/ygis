/** 解析・変換のツールの入力欄のうち、ラスタをいくつも使うもの：ラスタの一覧、隙間を調べる配置図、ラスタ演算の式（書き方は、tool-dialog.js の説明にある） */
import { compileCells } from '../analysis/raster-formula.js';
import { growBox } from '../core/geometry.js';
import { explain } from '../core/problem.js';
import { uniqueNames } from '../io/columns.js';
import { option } from './dialog.js';
import { h } from './dom.js';
import { filePicker } from './file-picker.js';
import { icon } from './icons.js';
import { sortList } from './sort-list.js';

const MAP_WIDTH = 240, MAP_HEIGHT = 110, MAP_EDGE = 4;          // 配置図の大きさ px
const BIN = 2, BINS = [MAP_WIDTH, MAP_HEIGHT].map((size) => (size - 2 * MAP_EDGE) / BIN);         // 隙間の印の大きさ px と、並ぶ数
const CHOSEN = '#2f73b7', TROUBLED = '#b3362b', FILLED = '#1f9a55';

/** ラスタの並び方の略図。states：ラスタ → stateOf の結果。番号は、一覧の番号（座標系の違うものは、描かない）。gaps：隙間を調べた結果（なければ null）、width：補う幅（これより広い隙間は、赤くする） */
function layoutMap(chosen, states, gaps, width) {
  const rasters = chosen.filter((raster) => !states.get(raster).isApart), [west, south, east, north] = growBox(rasters.flatMap(({ extent: [a, b, c, d] }) => [[a, b], [c, d]])), scale = Math.min((MAP_WIDTH - 2 * MAP_EDGE) / (east - west), (MAP_HEIGHT - 2 * MAP_EDGE) / (north - south));
  const left = (MAP_WIDTH - (east - west) * scale) / 2, top = (MAP_HEIGHT - (north - south) * scale) / 2;
  const boxes = rasters.map((raster) => {
    const [a, b, c, d] = raster.extent, x = left + (a - west) * scale, y = top + (north - d) * scale, w = (c - a) * scale, tall = (d - b) * scale, color = states.get(raster).trouble ? TROUBLED : CHOSEN;
    return `<rect x="${x}" y="${y}" width="${w}" height="${tall}" fill="${color}" fill-opacity=".18" stroke="${color}"/><text x="${x + w / 2}" y="${y + tall / 2}" fill="${color}">${chosen.indexOf(raster) + 1}</text>`;
  });
  const markOf = (color, isShown) => {
    const [wide, tall] = gaps.bin.map((size) => size * scale), path = [...gaps.widths].map((each, k) => (each && isShown(each) ? `M${left + (gaps.x0 - west) * scale + k % gaps.w * wide} ${top + (north - gaps.y0) * scale + Math.floor(k / gaps.w) * tall}h${wide}v${tall}h${-wide}z` : '')).join('');
    return `<path d="${path}" fill="${color}" stroke="${color}"/>`;
  };
  const marks = gaps ? [markOf(FILLED, (each) => each <= width), markOf(TROUBLED, (each) => each > width)] : [];
  return `<svg viewBox="0 0 ${MAP_WIDTH} ${MAP_HEIGHT}" role="img" aria-label="配置図">${[...boxes.reverse(), ...marks].join('')}</svg>`;          // 上のものほど、手前に描く
}

/** 'rasters'：いくつものラスタの一覧。上のものほど優先 */
export function rasterList({ items, file, starts, stateOf }, { project, open, changed }) {
  const all = items(project).map(({ layers: [layer] }) => layer);
  let chosen = starts(project), value = null;
  const change = (next) => {
    chosen = next;
    value = null;
    changed();
  };
  const list = sortList('ul.raster-list', '入力レイヤ', { onMove: change });
  const adder = h('select', { 'aria-label': 'レイヤから追加', onchange: () => change([...chosen, all[adder.value]]) }), files = filePicker({ file, text: 'ファイルを追加…', mixed: true }, { open, changed }, (layers) => { chosen = [...chosen, ...layers]; value = null; });
  const show = () => {
    const states = new Map(chosen.map((raster) => [raster, stateOf(raster, chosen)])), rest = all.filter((layer) => !chosen.includes(layer));
    list.show(chosen.map((raster, i) => {
      const { text, trouble } = states.get(raster);
      return { key: raster, title: raster.name, cells: [h('span.raster-number', {}, i + 1), h('span.sort-name', {}, raster.name), h('span.small', {}, text),
        h('button.tool.mini', { type: 'button', title: '一覧から外す', 'aria-label': `${raster.name} を一覧から外す`, onclick: () => change(chosen.filter((each) => each !== raster)) }, icon('close')), trouble && h('span.problem', {}, trouble)] };
    }));
    list.node.hidden = !chosen.length;
    adder.replaceChildren(option('', rest.length || !all.length ? 'レイヤから追加…' : 'すべてのレイヤを追加済み', true), ...rest.map((layer) => option(all.indexOf(layer), layer.name)));
    adder.disabled = !rest.length;
  };
  return {
    input: adder, beside: files.button, above: list.node, below: files.status, close: files.close,
    read: () => (chosen.length ? value ??= { name: chosen[0].name, layers: chosen } : null),
    sync: () => { if (!value) show(); },
    problem: () => files.problem() || (!chosen.length ? 'ラスタを追加してください。' : chosen.some((raster) => stateOf(raster, chosen).trouble) ? '赤い字のラスタは、いっしょに使えません。一覧から外してください。' : ''),
  };
}

/**
 * ラスタの配置図と、「隙間を調べる」のボタン。inspect(値, 略図の升目の数, progress) → { widest（一番広い隙間のセル数。なければ 0）, w, h, widths, x0, y0, bin（略図の1升の大きさ m） }
 * → { button, status, map, show(前の欄の値, 補う幅)：表示を合わせる, close()：小窓を閉じたとき }
 */
export function gapMap({ of, stateOf, inspect, max }, { changed }) {
  const map = h('div.raster-map'), status = h('span.small', { role: 'status' });
  let values = {}, rasters, gaps = null, task = null, drawn = '';
  const tell = (text, isTrouble = false) => { status.textContent = text; status.classList.toggle('problem', isTrouble); };
  const clear = () => { task?.abort(); task = gaps = null; tell(''); };
  const button = h('button', { type: 'button', async onclick() {
    const own = new AbortController();
    clear();
    task = own;
    button.disabled = true;
    try {
      gaps = await inspect(values, BINS, { signal: own.signal, onProgress: (text, ratio) => tell(`${text}（${Math.round(ratio * 100)}%）`) });
    } catch (error) {
      if (own.signal.aborted) return;
      tell(explain(error), true);
    }
    task = null;
    changed();
  } }, '隙間を調べる');
  const textOf = (width) => (!gaps.widest ? `${max} セルまでの隙間は、ありません。` : gaps.widest <= width ? `隙間は、一番広い所で ${gaps.widest} セルです。いまの幅で、すべて補えます（緑の所）。`
    : `いまの幅では、赤い所の隙間が残ります（一番広い所で ${gaps.widest} セル）。${gaps.widths.some((each) => each && each <= width) ? '緑の所は補います。' : ''}`);
  return {
    button, status, map, close: () => task?.abort(),
    show(given, width) {
      values = given;
      if (rasters !== given[of]) { clear(); rasters = given[of]; }
      const chosen = rasters?.layers ?? [], states = new Map(chosen.map((raster) => [raster, stateOf(raster, chosen)]));
      button.disabled = !!task || !chosen.length || [...states.values()].some(({ trouble }) => trouble);
      map.hidden = chosen.length < 2 && !gaps;
      const next = map.hidden ? '' : layoutMap(chosen, states, gaps, width);
      if (next !== drawn) map.innerHTML = drawn = next;
      if (gaps) tell(textOf(width));
    },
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
