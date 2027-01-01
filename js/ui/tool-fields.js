/** 解析・変換のツールの設定の小窓（tool-dialog.js）に並べる、入力欄の部品。欄の種類と書き方は、tool-dialog.js の説明にある */
import { looksLonLat } from '../core/crs.js';
import { num } from '../core/format.js';
import { option } from './dialog.js';
import { crsLabel, crsOptions, lastCrs } from './dialogs.js';
import { h } from './dom.js';
import { filePicker } from './file-picker.js';
import { valuesButton } from './form-parts.js';
import { formulaBox, gapMap, rasterList } from './raster-fields.js';
import { columnChecks, keyPairs, layerChecks } from './vector-fields.js';

/** 文字か、値から文字を作る関数 → 文字 */
export const textOf = (part, values) => (typeof part === 'function' ? part(values) : part);

/**
 * 1つの欄 (ツールの書いた設定, { project, selection, open, changed（値が変わったことを知らせる） }, 前に使った値, はじめから入れておくと決まっている値)
 * → { input, read() → 値, sync(前の欄の値)（表示を合わせる）, problem(値) → 入れられない理由, note() → 名前のうしろに付ける文字, above・beside・below：上・右・下に置く部品, close()：小窓を閉じたとき }。sync から後ろは省ける
 */
export const FIELDS = {
  layer({ accepts, prefer }, { project }) {
    const layers = project.layers.filter(accepts), first = accepts(project.selected ?? {}) ? project.selected : prefer?.(project);
    const input = h('select', {}, layers.map((layer, i) => option(i, layer.name, layer === first)));
    return { input, read: () => layers[input.value] };
  },
  source({ items, none, blank, unlike, label, ...spec }, { project, selection, open, changed }, _, given) {
    const list = items(project), found = [selection.layer, project.selected].map((wanted) => list.findIndex(({ layers }) => layers.includes(wanted))).find((at) => at >= 0);
    const input = h('select'), part = h('input', { type: 'checkbox', checked: true, onchange: () => changed() }), partText = h('span'), partRow = h('label.check', {}, part, partText);
    let known = {};
    const show = (at) => {
      input.replaceChildren(...(none || blank ? [option('', none ?? blank)] : list.length ? [] : [option('', 'ファイルを選んでください')]), ...list.map((item, i) => option(i, item.label ?? item.name)));
      input.value = at ?? '';
    };
    const addFiles = (layers) => {
      isChosen = true;
      const [{ name }] = layers;
      list.push({ name, layers, label: `${name}${layers.length > 1 ? ` ほか ${layers.length - 1}` : ''}（ファイル）` });
      show(list.length - 1);
    };
    show(blank ? undefined : found ?? (list.length === 1 || (list.length && !none) ? 0 : undefined));                  // 省ける欄は、迷わず決められるときだけ、はじめから選んでおく
    const at = given ? list.findIndex(({ layers }) => layers[0] === given[0]) : -1;
    if (at >= 0) show(at); else if (given) addFiles(given);
    let isChosen = !unlike;                    // unlike の欄は、選び直されるまで、その欄と違うレイヤを、自動で選んでおく
    const files = filePicker(spec, { open, changed }, addFiles);
    /** 選んである点・線・面のレイヤで、選択されている地物（すべてか、なければ空） */
    const chosenIn = ({ layers }) => {
      const [layer] = layers, isPart = layers.length === 1 && layer.geometry && selection.layer?.data === layer.data && selection.features.size < layer.features.length;
      return isPart ? layer.features.filter((feature) => selection.features.has(feature)) : [];
    };
    input.addEventListener('input', () => { files.tell(''); isChosen = true; });
    return {
      input, beside: files.button, below: [files.status, partRow], close: files.close,
      read() {
        const item = list[input.value];
        if (!item) return null;
        const { name, layers } = item, isOnly = !partRow.hidden && part.checked;
        if (known.item !== item || known.isOnly !== isOnly) known = { item, isOnly, value: { name, layers, ...(layers[0].features && { features: isOnly ? chosenIn(item) : layers.flatMap(({ features }) => features) }) } };          // 同じものを選んでいる間は、同じ値を返す（面の広さなどを、何度も計算しないように）
        return known.value;
      },
      sync(values) {
        if (!isChosen) {
          const others = list.flatMap(({ layers: [layer] }, i) => (layer.data === values[unlike]?.layers[0].data ? [] : [i])), picked = others.filter((i) => project.picked.includes(list[i].layers[0]));
          show([picked, others].find(({ length }) => length === 1)?.[0]);
        }
        const item = list[input.value], count = item ? chosenIn(item).length : 0;
        partRow.hidden = !count;
        partText.textContent = `選択した地物だけ（${num(count)} 件）`;
      },
      problem: (value) => files.problem() || (value || none ? '' : `「${label}」を選んでください。`),
    };
  },
  crs({ of, geographic = false, others = false, value }, { project }) {
    const input = h('select');
    let shown, own = null, isMixed = false, trouble = '', isChosen = false;
    const fill = (epsg) => {
      input.replaceChildren(...crsOptions(epsg, geographic, others).filter(Boolean));
      if (+input.value !== epsg) input.prepend(option(epsg, crsLabel(epsg), true));             // 一覧にない座標系（UTM など）
    };
    const read = () => +input.value || null;
    if (!of) {
      input.addEventListener('input', () => { isChosen = true; });
      return { input, read, sync(values) { const epsg = value(values, project) ?? lastCrs(); if (!isChosen && read() !== epsg) fill(epsg); } };
    }
    return {
      input, read,
      sync(values) {
        const layers = values[of]?.layers ?? [], layer = layers[0] ?? null;
        if (layer === shown) return;
        shown = layer;
        own = layer?.epsg ?? null;
        isMixed = layers.some(({ epsg }) => epsg !== own);
        trouble = isMixed && !layers.every(({ epsg }) => epsg) ? '座標系の情報がないファイルが混ざっています。そのファイルだけを、別に選んでください。' : '';
        if (isMixed) input.replaceChildren(option('', 'ファイルごとに違う座標系')); else fill(own ?? (geographic && looksLonLat(layer?.sourceExtent) ? 4326 : lastCrs()));
        input.disabled = !layer || isMixed;
      },
      note: () => (!shown ? '' : isMixed ? '（自動判定）' : !own ? '（情報がありません。選んでください）' : +input.value === own ? '（自動判定）' : '（手動）'),
      problem: () => trouble,
    };
  },
  number({ min, max, choices, unit = '', label, example = '', blank, recall, beside }, _, saved) {
    const input = h('input', { type: 'text', inputMode: 'decimal', value: saved ?? '', autocomplete: 'off' });
    let isTyped = false;
    input.addEventListener('input', () => { isTyped = true; });
    return {
      input, beside: [choices && valuesButton(input, label, [...(blank === undefined ? [] : [['', '自動']]), ...choices.map((value) => [value, `${value} ${unit}`])]), beside?.()],
      read: () => Number(input.value.normalize('NFKC').trim() || (blank ?? NaN)),
      sync(values) {
        input.placeholder = textOf(example, values);
        if (recall && !isTyped) input.value = recall(values) ?? '';
      },
      problem: (value) => (value === blank || (value >= min && value <= max) ? '' : `「${label}」は、${min}〜${max} の数字で入れてください。`),
    };
  },
  gaps(spec, context, saved) {
    const { button, status, map, show, close } = gapMap(spec, context), width = FIELDS.number({ ...spec, beside: () => button }, context, saved);
    return { ...width, below: [status, map], close, sync: (values) => show(values, width.read()) };
  },
  text(_, __, saved) {
    const input = h('input', { type: 'text', value: saved, autocomplete: 'off' });
    return { input, read: () => input.value.trim() };
  },
  check(_, __, saved) {
    const input = h('input', { type: 'checkbox', checked: saved });
    return { input, read: () => input.checked };
  },
  choice({ options }, _, saved) {
    const input = h('select');
    let shown = '', values = [], wanted = saved;
    return {
      input, read: () => values[input.value],
      sync(others) {
        const list = options(others), key = JSON.stringify(list);
        if (key === shown) return;
        wanted = values[input.value] ?? wanted;
        shown = key;
        values = list.map(([value]) => value);
        input.replaceChildren(...list.map(([, text], i) => option(i, text)));
        input.value = Math.max(0, values.indexOf(wanted));
      },
    };
  },
  rasters: rasterList,
  formula: formulaBox,
  layers: layerChecks,
  keys: keyPairs,
  columns: columnChecks,
  name({ value }) {
    const input = h('input', { type: 'text', autocomplete: 'off' });
    let named = false;
    input.addEventListener('input', () => { named = true; });
    return { input, read: () => input.value.trim(), sync(others) { if (!named) input.value = value(others); }, problem: (name) => (name ? '' : '名前を入れてください。') };
  },
};
