/**
 * QGIS のスタイルファイル（.qml。中身は XML）を読む・書く。読んだ結果は、見た目の記録 look（形は style-file.js）。
 *  読めるもの … 点・線・面：「単一定義」「カテゴリ値による定義」「連続値による定義」とラベル。ラスタ：「単バンド疑似カラー」「単バンドグレー」「カテゴリ値パレット」「陰影図」。
 *  YGIS にない飾りは、いちばん近い見た目に直して、そのことを look.notes に書いておく。.qml の中のプログラム（Python）は、読みも実行もしない。
 */
import { clamp, fixed, unitAfter } from '../core/format.js';
import { numbersIn, OTHER_COLOR } from '../layers/categories.js';
import { MOST_DECIMALS, UNIT_LENGTH } from '../layers/dem-layer.js';
import { colorsOf, hasFill, isNumeric, widthOf } from '../layers/vector-layer.js';
import { classLabels, decimalsIn, decimalsOf, FEWEST_CLASSES, hexOf, isHexColor, MOST_CLASSES, OWN_RAMP, RAMPS, rgbOf, stopsOf } from '../map/color-ramps.js';

const PIXELS = { MM: 96 / 25.4, Point: 96 / 72, Inch: 96, Pixel: 1 };             // 長さの単位 → 画面の px
const SYMBOLS = { marker: 'point', line: 'line', fill: 'polygon' };
const PLAIN = ['SimpleMarker', 'SimpleLine', 'SimpleFill'];                        // 飾りのない記号
const RENDERERS = { RuleRenderer: 'ルールによる定義', heatmapRenderer: 'ヒートマップ', nullSymbol: 'シンボルなし', multibandcolor: 'マルチバンドカラー', contour: '等高線' };
const NOTES = {
  look: '模様・破線・丸以外の点などの飾りは、1色の塗り・線・丸に直しました',
  length: '地図上の長さ（m など）で決めてある太さは、いまの太さのままです',
  each: '枠線や不透明度は、色ごとには変えられないので、いちばん多いものにそろえました',
  hidden: 'QGIS で非表示にしてあるものも、表示しています',
  label: 'ラベルは、式や条件で作ってあるため、読み込んでいません',
  merged: `階級が多いので、${MOST_CLASSES} 階級にまとめました`,
  single: '値ごとの色は、「その値まで」の階級として塗ります',
  alpha: '階級ごとに違う透明さは、読み込んでいません',
  shade: 'QGIS では、塗り分けと陰影を1枚に重ねられないので、塗り分けだけを書き出しました',
  major: '等高線の太い線（計曲線）は、書き出していません',
  empty: '数値の入っていない地物は、QGIS では表示されません',
};

// ---- 読む ----

const children = (node, name) => [...node.children].filter(({ tagName }) => tagName === name);
const child = (node, name) => children(node, name)[0];

/** 色の文字（「255,127,0,255,…」か「#ff7f00」）→ { color, alpha }（色でなければ null） */
function readColor(text) {
  if (isHexColor(text ?? '')) return { color: text.toLowerCase(), alpha: 1 };
  const [r, g, b, a = 255] = (text ?? '').split(',').map((part) => (part.trim() ? +part : NaN));
  return [r, g, b].every((value) => value >= 0 && value <= 255) ? { color: hexOf([r, g, b]), alpha: a >= 0 ? a / 255 : 1 } : null;
}

/** 記号の中の1枚（<layer>）の設定。書き方は、版によって <Option name value> か <prop k v> */
function readParts(symbol) {
  return children(symbol, 'layer').filter((layer) => layer.getAttribute('enabled') !== '0').map((layer) => {
    const map = child(layer, 'Option'), kind = layer.getAttribute('class') ?? '';
    const values = new Map([...(map ? children(map, 'Option').map((item) => ['name', 'value'].map((key) => item.getAttribute(key))) : []), ...children(layer, 'prop').map((item) => ['k', 'v'].map((key) => item.getAttribute(key)))]);
    return { kind, get: (name) => values.get(name) ?? '', edge: /Line$/.test(kind) ? 'line' : 'outline' };
  });
}

/** 記号（<symbol>）→ { line, width（線）, fill, fillColor, fillOpacity（塗り）, size, fade（塗る所がないときの、線の不透明度） }。notes：直したことの一覧（Set） */
function readSymbol(symbol, geometry, notes) {
  const parts = readParts(symbol), alpha = +(symbol.getAttribute('alpha') ?? 1);
  const length = (part, name) => {
    const scale = PIXELS[part.get(`${name}_unit`) || 'MM'];
    if (!scale) notes.add(NOTES.length);
    return scale ? part.get(name) * scale : undefined;
  };
  const inner = geometry === 'line' ? null : parts.find((part) => part.edge === 'outline' && part.get('style') !== 'no' && readColor(part.get('color')));
  const rim = parts.findLast((part) => part.get(`${part.edge}_style`) !== 'no' && readColor(part.get(`${part.edge}_color`)));
  const isFancy = ({ kind, edge, get }) => !PLAIN.includes(kind) || !['', 'solid', 'no'].includes(get('style')) || !['', 'solid', 'no'].includes(get(`${edge}_style`)) || get('use_custom_dash') === '1' || (kind === 'SimpleMarker' && get('name') !== 'circle');
  if (parts.length > 1 || parts.some(isFancy)) notes.add(NOTES.look);

  const look = { fill: geometry === 'line' ? undefined : !!inner, width: 0, fade: 1 };
  if (inner) {
    const { color, alpha: own } = readColor(inner.get('color'));
    Object.assign(look, { fillColor: color, fillOpacity: +(alpha * own).toFixed(2) });
  }
  if (rim) {
    const { color, alpha: own } = readColor(rim.get(`${rim.edge}_color`)), width = length(rim, `${rim.edge}_width`);
    Object.assign(look, { line: color, width: width === undefined ? undefined : clamp(Math.round((width || 1) * 2) / 2, 0.5, 12) }, !inner && { fade: alpha * own });      // QGIS の 0 は「いちばん細い線」
  }
  if (geometry === 'point') {
    const size = parts[0] && length(parts[0], 'size');
    look.size = size ? clamp(Math.round(size + (look.width ?? 0)), 4, 30) : undefined;
  }
  return look;
}

/** look のうち、決まっているものだけを、レイヤの見た目の設定の名前にする */
const styleOf = ({ line, width, fill, fillColor, fillOpacity, size }) => Object.fromEntries(Object.entries({ color: line, width, fill, fillColor, fillOpacity, size }).filter(([, value]) => value !== undefined));

/** いくつもの記号に共通の見た目（項目ごとに、いちばん多いもの） */
function commonOf(looks, notes) {
  const names = ['line', 'width', 'fill', 'fillOpacity', 'size', 'fade'];
  return Object.fromEntries(names.map((name) => {
    const counts = new Map();
    looks.forEach((look) => counts.set(look[name], (counts.get(look[name]) ?? 0) + 1));
    if (name === 'line' && looks.every(({ fill }) => !fill)) return [name];                // 塗る所がないときの線の色は、カテゴリごとの色
    if (counts.size > 1) notes.add(NOTES.each);
    return [name, [...counts].toSorted((a, b) => b[1] - a[1])[0][0]];
  }));
}

/** 塗り分けに使う色：塗る所があれば塗り、なければ線の色 */
const tintOf = ({ fill, fillColor, line }) => (fill ? fillColor : line) ?? OTHER_COLOR;

const unquoted = (name) => (/^".*"$/.test(name) ? name.slice(1, -1).replaceAll('""', '"') : name);

function readVector(root, renderer) {
  const type = renderer.getAttribute('type'), symbols = new Map(children(child(renderer, 'symbols') ?? renderer, 'symbol').map((symbol) => [symbol.getAttribute('name'), symbol])), notes = new Set();
  const [first] = symbols.values(), geometry = SYMBOLS[first?.getAttribute('type')] ?? null;
  const opacity = +(child(root, 'layerOpacity')?.textContent ?? 1), look = { type: 'vector', geometry, opacity, style: {}, notes: [] };
  if (!first || !['singleSymbol', 'categorizedSymbol', 'graduatedSymbol'].includes(type)) return { ...look, problem: `QGIS の「${RENDERERS[type] ?? type}」は、YGIS にはない塗り分け方です。QGIS で「単一定義」「カテゴリ値による定義」「連続値による定義」のどれかにして、保存し直してください。` };
  const read = (symbol) => readSymbol(symbol, geometry, notes);
  if (type === 'singleSymbol') {
    const whole = read(first);
    look.style = { ...styleOf(whole), categorized: false };
    look.opacity *= whole.fade;
  } else if (type === 'graduatedSymbol') {
    const ranges = children(child(renderer, 'ranges') ?? renderer, 'range').filter((item) => symbols.has(item.getAttribute('symbol'))).map((item) => {
      if (item.getAttribute('render') === 'false') notes.add(NOTES.hidden);
      return { look: read(symbols.get(item.getAttribute('symbol'))), value: numberOf(item.getAttribute('upper')), label: item.getAttribute('label')?.trim() ?? '' };
    }).filter(({ value }) => !Number.isNaN(value)).sort((a, b) => a.value - b.value);
    const widths = ranges.map((item) => item.look.width), isLine = geometry === 'line' && widths.every(Boolean), common = commonOf(ranges.map((item) => (isLine ? { ...item.look, width: widths[0] } : item.look)), notes);      // 線の太さは、階級ごとに変えられる
    const classes = classesOf(ranges.map((item) => ({ value: item.value, color: tintOf(item.look), label: item.label })), false, notes);
    if (!classes) return { ...look, problem: `階級の数が足りません（${FEWEST_CLASSES} つ以上いります）。` };
    const { classed, ...grades } = classes;
    look.style = { ...styleOf(common), categorized: false, graded: true, gradeField: unquoted(renderer.getAttribute('attr') ?? ''), ...grades, topWidth: isLine && widths.at(-1) !== widths[0] ? widths.at(-1) : 0 };
    look.opacity *= common.fade;
  } else {
    const items = children(child(renderer, 'categories'), 'category').filter((item) => symbols.has(item.getAttribute('symbol'))).map((item) => {
      const list = children(item, 'val'), nodes = list.length ? list : [item];
      if (item.getAttribute('render') === 'false') notes.add(NOTES.hidden);
      return { look: read(symbols.get(item.getAttribute('symbol'))), label: list.length > 1 ? '' : item.getAttribute('label') ?? '',
        values: nodes.map((node) => (node.getAttribute('type') === 'NULL' ? '' : node.getAttribute('value') ?? '')), isRest: !list.length && item.getAttribute('type') !== 'NULL' && !item.getAttribute('value') };
    });
    if (!items.length) return { ...look, problem: 'カテゴリが1つも入っていません。' };
    const common = commonOf(items.map((item) => item.look), notes);
    const rest = items.find(({ isRest }) => isRest);              // 「その他すべての値」の行
    look.style = { ...styleOf(common), categorized: true, categoryField: unquoted(renderer.getAttribute('attr') ?? ''),
      categories: items.filter((item) => item !== rest).flatMap((item) => item.values.map((value) => ({ value, color: tintOf(item.look), ...(item.label && item.label !== value && { label: item.label }) }))) };
    look.opacity *= common.fade;
    if (rest) look.rest = tintOf(rest.look);
  }
  Object.assign(look.style, readLabels(root, notes));
  return { ...look, opacity: +look.opacity.toFixed(2), notes: [...notes] };
}

/** ラベルの式のうち、読めるもの：フィールドの名前だけか、小数のけた数と単位を付けたもの（labelFormula が書く形） */
const LABEL_FORMULA = /^(?:format_number\(("[^"]+"),\s*(\d+)\)|("[^"]+"))(?:\s*\|\|\s*'((?:[^']|'')*)')?$/;

/** ラベル（属性の文字）の設定。書かれていなければ、何も変えない */
function readLabels(root, notes) {
  const isOn = root.getAttribute('labelsEnabled'), labeling = child(root, 'labeling'), settings = labeling && child(labeling, 'settings'), text = settings && child(settings, 'text-style');
  if (isOn !== '1') return isOn === '0' ? { labels: false } : {};
  const written = text?.getAttribute('fieldName') ?? '', [, number, digits, plain, unit = ''] = (text?.getAttribute('isExpression') === '1' && written.match(LABEL_FORMULA)) || [null, null, null, text?.getAttribute('isExpression') === '1' ? '' : written], name = number ?? plain;
  if (!name) { notes.add(NOTES.label); return { labels: false }; }
  const size = text.getAttribute('fontSize') * (PIXELS[text.getAttribute('fontSizeUnit')] ?? PIXELS.Point), color = readColor(text.getAttribute('textColor'));
  return { labels: true, labelField: unquoted(name), labelDecimals: digits ? Math.min(+digits, MOST_DECIMALS) : -1, labelUnit: unit.replaceAll("''", "'").trim().slice(0, UNIT_LENGTH), ...(size > 0 && { labelSize: clamp(Math.round(size), 8, 30) }), ...(color && { labelColor: color.color }), ...readHalo(settings.querySelector('text-buffer'), notes) };
}

/** ラベルの縁取り（QGIS の「バッファ」） */
function readHalo(buffer, notes) {
  if (!buffer) return {};
  if (buffer.getAttribute('bufferDraw') !== '1') return { labelHalo: false };
  const scale = PIXELS[buffer.getAttribute('bufferSizeUnits') || 'MM'], width = buffer.getAttribute('bufferSize') * scale, color = readColor(buffer.getAttribute('bufferColor'));
  if (!scale) notes.add(NOTES.length);
  return { labelHalo: width !== 0, ...(width > 0 && { labelHaloWidth: clamp(Math.round(width * 2) / 2, 0.5, 5) }), ...(color && { labelHaloColor: color.color }) };
}

// 読む：ラスタ

const numberOf = (text) => (text === 'inf' ? Infinity : +(+text).toPrecision(12));       // 13.319999999999999 は 13.32 に直す
const readItems = (nodes) => nodes.map((node) => ({ value: numberOf(node.getAttribute('value')), color: readColor(node.getAttribute('color'))?.color, alpha: +(node.getAttribute('alpha') ?? 255) / 255, label: node.getAttribute('label')?.trim() ?? '' }))
  .filter(({ value, color }) => !Number.isNaN(value) && color).sort((a, b) => a.value - b.value);

function readRaster(renderer) {
  const type = renderer.getAttribute('type'), notes = new Set(), look = { type: 'raster', opacity: +(renderer.getAttribute('opacity') ?? 1), notes: [] }, refuse = (problem) => ({ ...look, style: {}, problem });
  if (type === 'hillshade') return { ...look, style: { mode: 'shade', azimuth: +renderer.getAttribute('azimuth') % 360, altitude: clamp(+renderer.getAttribute('angle'), 10, 85) } };
  if (type === 'singlebandgray') {
    const stretch = child(renderer, 'contrastEnhancement'), [min, max] = ['minValue', 'maxValue'].map((name) => numberOf((stretch && child(stretch, name)?.textContent) || NaN));
    return { ...look, style: { mode: 'color', classed: false, ramp: 'gray', reversed: renderer.getAttribute('gradient') === 'WhiteToBlack', ...(min < max && { min, max }) } };
  }
  const shader = renderer.querySelector('colorrampshader'), palette = child(renderer, 'colorPalette'), isPalette = type === 'paletted' && palette;
  if (!isPalette && !shader) return refuse(`QGIS の「${RENDERERS[type] ?? type}」は、このレイヤには使えません。QGIS で「単バンド疑似カラー」にして、保存し直してください。`);
  const items = readItems(isPalette ? children(palette, 'paletteEntry') : children(shader, 'item')), way = isPalette ? 'EXACT' : shader.getAttribute('colorRampType') ?? 'INTERPOLATED';
  const alphas = new Set(items.map(({ alpha }) => alpha));
  if (alphas.size > 1) notes.add(NOTES.alpha); else if (alphas.size) look.opacity *= items[0].alpha;
  const style = way === 'INTERPOLATED' ? smoothOf(items) : classesOf(items, way === 'EXACT', notes);
  if (!style) return refuse('色と値の組が足りません（2つ以上いります）。');
  const suffix = shader && child(shader, 'rampLegendSettings')?.getAttribute('suffix')?.trim();
  return { ...look, opacity: +look.opacity.toFixed(2), style: { mode: 'color', ...(suffix && { unit: suffix }), ...style }, notes: [...notes] };
}

/** 連続の色。YGIS のカラーランプと同じ並びなら、その名前にする */
function smoothOf(items) {
  const known = items.filter(({ value }) => Number.isFinite(value)), [min, max] = [known[0]?.value, known.at(-1)?.value];
  if (!(min < max)) return null;
  const stops = known.map(({ value, color }) => [+((value - min) / (max - min)).toFixed(6), color]), colors = stops.map(([, color]) => color).join(), isEven = stops.every(([place], k) => Math.abs(place - k / (stops.length - 1)) < 1e-4);
  const named = (reversed) => (isEven ? Object.keys(RAMPS).find((id) => (reversed ? RAMPS[id].stops.toReversed() : RAMPS[id].stops).join() === colors) : null), same = named(false), opposite = named(true);
  return { classed: false, min, max, ...(same || opposite ? { ramp: same ?? opposite, reversed: !same } : { ramp: OWN_RAMP, stops, reversed: false }) };
}

/** 階級の名前 label に、数 value が（書いてあるけた数に丸めて）入っているか */
const mentions = (label, value) => (label.replace(/(\d),(?=\d{3})/g, '$1').match(/\d+(\.\d+)?/g) ?? []).some((text) => Math.abs(text - Math.abs(value)) <= 0.5 * 10 ** -decimalsIn(text) + 1e-9);

/** 階級区分。isSingle：値ごとの色（その値と同じセルだけを塗るもの）か */
function classesOf(all, isSingle, notes) {
  let items = all;
  if (items.length < FEWEST_CLASSES) return null;
  if (isSingle) notes.add(NOTES.single);
  if (items.length > MOST_CLASSES) {
    notes.add(NOTES.merged);
    const ends = Array.from({ length: MOST_CLASSES }, (_, k) => Math.ceil((k + 1) * all.length / MOST_CLASSES) - 1);
    items = ends.map((end, k) => ({ value: all[end].value, color: all[Math.ceil(((ends[k - 1] ?? -1) + 1 + end) / 2)].color, label: '' }));
  }
  const limits = items.slice(0, -1).map(({ value }) => value), labels = items.map(({ label }) => (label === 'inf' ? '' : label)), classes = { limits, colors: items.map(({ color }) => color) };
  const words = [...new Set(labels.map((label) => label.replace(/inf|[-+]?\d[\d.,]*(e[-+]?\d+)?/gi, ' ').replace(/[<>=≤≥~〜～–−\-\s]+/g, ' ').trim()))].filter(Boolean), [unit = ''] = words;
  const isRange = !isSingle && words.length <= 1 && unit.length <= UNIT_LENGTH && !/以|未満|超|より/.test(unit) && labels.every((label, k) => !label || mentions(label, limits[Math.min(k, limits.length - 1)]));       // 値の範囲だけの名前（「5 - 10 m」など）なら、YGIS が付けるものに任せる
  if (!isRange) return { classed: true, reversed: false, classes: { ...classes, labels: labels.map((label, k) => label || (isSingle ? String(items[k].value) : '')) } };
  const digits = Math.max(0, ...labels.flatMap((label) => (label.match(/\d+(\.\d+)?/g) ?? []).map(decimalsIn))), isLong = labels.some(Boolean) && digits < Math.max(...limits.map(decimalsIn));
  return { classed: true, reversed: false, classes, decimals: isLong ? Math.min(digits, 6) : -1, ...(unit && { unit }) };
}

/** .qml の文字 → 見た目の記録。QGIS のスタイルファイルでなければ null */
export function decodeQml(text) {
  const root = new DOMParser().parseFromString(text, 'application/xml').documentElement;
  if (root.tagName !== 'qgis' || root.querySelector('parsererror')) return null;
  const raster = root.querySelector('rasterrenderer'), vector = child(root, 'renderer-v2');
  return raster ? readRaster(raster) : vector ? readVector(root, vector) : { type: null, notes: [], problem: 'この .qml には、見た目（シンボロジ）の設定が入っていません。' };
}

// ---- 書く ----

const escaped = (value) => String(value).replace(/[&<>"\n\r\t]/g, (letter) => `&#${letter.charCodeAt(0)};`).replace(/[\0-\x1f]/g, '');
/** XML の1組。inside：中に入れるもの（ほかの組の文字か、数。一覧にしてもよい） */
function tag(name, attributes, ...inside) {
  const start = `<${name}${Object.entries(attributes).map(([key, value]) => ` ${key}="${escaped(value)}"`).join('')}`, parts = inside.flat(), gap = typeof parts[0] === 'string' ? '\n' : '';
  return parts.length ? `${start}>${gap}${parts.join('\n')}${gap}</${name}>` : `${start}/>`;
}
const rgba = (hex, alpha = 1) => [...rgbOf(hex), Math.round(alpha * 255)].join(',');
const mm = (pixels) => +(pixels / PIXELS.MM).toFixed(4);

/** 1つ分の記号。category：カテゴリ色と段階のとき、その1つ */
function symbolOf(layer, name, category = null) {
  const { geometry, style: { size, fillOpacity } } = layer, width = widthOf(layer, category), { line, fill } = colorsOf(layer, category), filled = hasFill(layer);
  const edge = { outline_color: rgba(line), outline_style: width ? 'solid' : 'no', outline_width: mm(width), outline_width_unit: 'MM', joinstyle: 'round' };
  const [type, kind, options] = {
    point: ['marker', 'SimpleMarker', { name: 'circle', color: rgba(fill, filled ? fillOpacity : 0), ...edge, size: mm(Math.max(1, size - width)), size_unit: 'MM' }],
    line: ['line', 'SimpleLine', { line_color: rgba(line), line_style: 'solid', line_width: mm(width), line_width_unit: 'MM', capstyle: 'round', joinstyle: 'round' }],
    polygon: ['fill', 'SimpleFill', { color: rgba(fill, fillOpacity), style: filled ? 'solid' : 'no', ...edge }],
  }[geometry];
  return tag('symbol', { type, name, alpha: 1, clip_to_extent: 1, force_rhr: 0 },
    tag('layer', { class: kind, enabled: 1, pass: 0, locked: 0 }, tag('Option', { type: 'Map' }, Object.entries(options).map(([key, value]) => tag('Option', { type: 'QString', name: key, value })))));
}

/** 塗り分けの部分（<renderer-v2>） */
function rendererOf(layer, notes) {
  const { style, fields, features, categories } = layer, wrap = (type, attributes, list, groups) => tag('renderer-v2', { type, ...attributes, symbollevels: 0, enableorderby: 0, forceraster: 0 }, ...list, tag('symbols', {}, groups.map((item, k) => symbolOf(layer, k, item))));
  if (!categories) return wrap('singleSymbol', {}, [], [null]);
  if (!style.graded) {
    return wrap('categorizedSymbol', { attr: style.categoryField }, [tag('categories', {}, categories.map((item, k) => tag('category', { symbol: k, type: item.value === '' ? 'NULL' : 'string', value: item.value === '' ? 'NULL' : item.value ?? '', label: item.label ?? (item.value === null ? 'そのほか' : item.value), render: 'true' })))], categories);
  }
  const { limits } = style.classes, values = numbersIn(features, fields.findIndex(({ name }) => name === style.gradeField)), groups = categories.filter(({ value }) => value !== null);
  if (groups.length < categories.length) notes.push(NOTES.empty);
  const ends = [Math.min(limits[0], values[0] ?? Infinity), ...limits, Math.max(limits.at(-1), values.at(-1) ?? -Infinity)];      // QGIS の階級には、下の端と上の端もいる
  return wrap('graduatedSymbol', { attr: style.gradeField, graduatedMethod: 'GraduatedColor' }, [tag('ranges', {}, groups.map(({ label }, k) => tag('range', { symbol: k, lower: ends[k], upper: ends[k + 1], label, render: 'true' })))], groups);
}

/** ラベルに使うもの：フィールドの名前か、小数のけた数と単位を付ける式 */
function labelFormula({ labelDecimals, labelUnit }, field) {
  const name = `"${field.name}"`, value = labelDecimals >= 0 && isNumeric(field) ? `format_number(${name},${labelDecimals})` : name;
  if (value === name && !labelUnit) return { fieldName: field.name, isExpression: 0 };
  return { fieldName: `${value}${labelUnit ? ` || '${unitAfter(labelUnit).replaceAll("'", "''")}'` : ''}`, isExpression: 1 };
}

function vectorParts(layer, notes) {
  const { style, geometry, opacity, fields } = layer;
  if (geometry === 'line' && style.majorField && style.majorStep) notes.push(NOTES.major);
  const label = fields.find(({ name }) => name === style.labelField) ?? fields[0];
  return [
    rendererOf(layer, notes),
    ...(style.labels && label ? [tag('labeling', { type: 'simple' }, tag('settings', { calloutType: 'simple' }, tag('text-style', { ...labelFormula(style, label), fontSize: +(style.labelSize / PIXELS.Point).toFixed(2), fontSizeUnit: 'Point', textColor: rgba(style.labelColor), textOpacity: 1 },
      tag('text-buffer', { bufferDraw: +style.labelHalo, bufferSize: mm(style.labelHaloWidth), bufferSizeUnits: 'MM', bufferColor: rgba(style.labelHaloColor), bufferOpacity: 1, bufferJoinStyle: 128, bufferNoFill: 1 }))))] : []),
    tag('layerOpacity', {}, opacity), tag('layerGeometryType', {}, ['point', 'line', 'polygon'].indexOf(geometry)),
  ];
}

function rasterParts({ style, opacity }, notes) {
  const common = { band: 1, opacity, alphaBand: -1, nodataColor: '' }, { min, max, unit } = style, digits = decimalsOf(style);
  if (style.mode === 'shade') return [tag('pipe', {}, tag('rasterrenderer', { type: 'hillshade', ...common, azimuth: style.azimuth, angle: style.altitude, zfactor: 1, multidirection: 0 }))];
  if (style.mode === 'relief') notes.push(NOTES.shade);
  const names = style.classed ? classLabels(style) : [], { limits, colors } = style.classes;
  const items = style.classed ? colors.map((color, k) => ({ value: limits[k] ?? 'inf', color, label: names[k] })) : stopsOf(style).map(([place, color]) => { const value = +(min + (max - min) * place).toPrecision(12); return { value, color, label: `${fixed(value, digits)}${unitAfter(unit)}` }; });
  return [tag('pipe', {}, tag('rasterrenderer', { type: 'singlebandpseudocolor', ...common, classificationMin: min, classificationMax: max },
    tag('rastershader', {}, tag('colorrampshader', { colorRampType: style.classed ? 'DISCRETE' : 'INTERPOLATED', classificationMode: 1, clip: 0, minimumValue: min, maximumValue: max, labelPrecision: digits },
      items.map((item) => tag('item', { ...item, alpha: 255 })), tag('rampLegendSettings', { useContinuousLegend: 1, orientation: 2, direction: 0, prefix: '', suffix: unitAfter(unit), minimumLabel: '', maximumLabel: '' })))))];
}

/** レイヤの見た目 → { text：.qml の文字, notes：QGIS では同じにならないことの一覧 } */
export function encodeQml(layer) {
  const notes = [], isVector = layer.type === 'vector', parts = (isVector ? vectorParts : rasterParts)(layer, notes);
  const root = tag('qgis', { version: '3.34.0', styleCategories: 'AllStyleCategories', ...(isVector && { labelsEnabled: +layer.style.labels }) }, parts, ...(isVector ? [] : [tag('blendMode', {}, 0)]));
  return { text: `<!DOCTYPE qgis PUBLIC 'http://mrcc.com/qgis.dtd' 'SYSTEM'>\n${root}\n`, notes };
}
