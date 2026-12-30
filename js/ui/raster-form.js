/** 高さのラスタ（DEM・DSM・DCM・SLOPE・その他）の「種類」と「シンボロジ」（見た目）の設定欄 */
import { showsTrees } from '../analysis/forest.js';
import { short } from '../core/format.js';
import { RASTER_KINDS } from '../layers/dem-layer.js';
import { equalClasses, isAsChosen, OWN_RAMP, paletteClasses, rampBackground } from '../map/color-ramps.js';
import { classCount, classList, NUMBER_NOTE, numberFields, presetOptions, rampOptions } from './class-form.js';
import { option, segmented, table } from './dialog.js';
import { h } from './dom.js';
import { percent, runAll, slider } from './form-parts.js';
import { info } from './info.js';

export const MODES = [['relief', '陰影＋塗り分け'], ['color', '塗り分け'], ['shade', '陰影']];
const RANGES = { dcm: '木の高さの範囲', slope: '傾斜の範囲', other: '値の範囲' };      // そのほかの種類は、標高
const OWN = '';                      // 階級の色のもとの欄で、「カスタム」（自分で決めた色と値）を表す値
/** ラスタの種類の説明 [[名前, 説明]…] */
export const KIND_NOTES = [
  [RASTER_KINDS.dem, '地面の標高。3D の地面と、距離・面積・断面図の計算に使います（いくつもあれば、つないで使います）。'],
  [RASTER_KINDS.dsm, '木や建物を含む、表面の標高。DEM との差から、樹高も分かります。'],
  [RASTER_KINDS.dcm, '地面からの木の高さ（樹高）。3D では「🌲 森の立体化」ができます。'],
  [RASTER_KINDS.slope, '地面の傾き（角度）。'],
  [RASTER_KINDS.other, 'CS立体図など、そのほかの数値のラスタ。'],
];

/** ラスタの「種類」（何のデータか）を選ぶ欄 */
export function kindField(layer, loader) {
  const chooser = h('select', { 'aria-label': '種類', onchange: () => loader.setKind(layer, chooser.value) }, Object.entries(RASTER_KINDS).map(([kind, label]) => option(kind, label, kind === layer.kind)));
  return h('div.kind-field', {}, h('span', {}, '種類', info('ラスタの種類', table(KIND_NOTES),
    '読み込むときに、自動で見分けます。種類を変えると、見た目も、その種類の初めの設定になります。')), chooser);
}

/** DCM の「🌲 森の立体化」：3D のときだけ使える */
function standCard(updates, layer, set, view) {
  const input = h('input.switch', { type: 'checkbox', role: 'switch', 'aria-label': '森の立体化', onchange: () => set({ stands: input.checked }) }), state = h('output'), { style } = layer, seesTrees = showsTrees(layer.raster);
  const natural = h('fieldset.plain', { disabled: !seesTrees }, slider(updates, style, set, ['天然林の範囲', 'balance', 0, 100, 5, null, 100],
    seesTrees ? '天然林（黄緑）で塗る範囲を調整します' : 'セルが粗いため、天然林と人工林を見分けられません'));
  const card = h('fieldset.stand-card', {}, h('label.stand-switch', {}, h('strong', {}, '🌲 森の立体化'), input, state),
    slider(updates, style, set, ['木とみなす高さ', 'least', 0, 15, 0.5, (value) => `${short(value)} m〜`], 'これより低い所には、木を立てません'), natural);
  updates.push(() => {
    input.checked = style.stands;
    state.textContent = style.stands ? 'ON' : 'OFF';
    card.disabled = !view.is3d;
    card.title = view.is3d ? '' : '3D に切り替えると使えます';
  });
  return card;
}

/** 塗り分け：「連続（段彩）」と「階級区分」の切り替えと、それぞれの設定 */
function colorFields(updates, layer, set, view) {
  const { style, stats, kind } = layer;
  const method = segmented('塗り分け', [[false, '連続（段彩）'], [true, '階級区分']], (classed) => set({ classed }));

  // 連続
  const loaded = option(OWN_RAMP, 'カスタム（読み込んだ色）'), ramp = h('select', { onchange: () => set({ ramp: ramp.value }) }, loaded, rampOptions()), preview = h('div.ramp-preview');
  const smooth = [h('label.named-select', {}, 'カラーランプ', ramp), preview];

  // 階級区分
  const own = option(OWN, 'カスタム');
  const palette = h('select', { onchange: () => set({ palette: palette.value, classes: paletteClasses(palette.value, style.classes, style.reversed) }) }, own,
    h('optgroup', { label: 'プリセット（境界の値と色）' }, presetOptions()), h('optgroup', { label: 'カラーランプ（色だけ）' }, rampOptions()));
  /** 階級の数か、値の範囲が変わったとき：同じ幅の階級に分け直す */
  const divide = (number, extent = {}) => ({ ...extent, classes: equalClasses({ ...style, ...extent }, number) });
  const steps = [h('label.named-select', {}, '階級の色', palette), classCount(updates, style, (number) => set(divide(number)), '等間隔で自動分類')];

  // 共通：色の向きと、値の範囲（連続では色を割り当てる範囲、階級区分では自動分類する範囲）
  const stretch = (extent) => set(style.classed ? divide(style.classes.colors.length, extent) : extent);
  const reversed = h('input', { type: 'checkbox', onchange: () => set({ reversed: reversed.checked, classes: { ...style.classes, colors: style.classes.colors.toReversed() } }) });
  const limit = (key, label) => {
    const input = h('input', { type: 'number', step: 'any', 'aria-label': label, onchange: () => {
      const value = input.valueAsNumber, next = { min: style.min, max: style.max, [key]: value };
      if (Number.isFinite(value) && next.min < next.max) stretch(next); else sync();
    } });
    updates.push(() => { input.value = short(style[key]); });
    return input;
  };
  const range = (label, title, find) => h('button', { type: 'button', title, onclick: () => {
    const found = find();
    if (found && found[1] > found[0]) stretch({ min: found[0], max: found[1] });
  } }, label);
  const numbers = numberFields(updates, style, set, [NUMBER_NOTE]), list = classList(updates, style, set);
  const inView = range('画面の範囲', '画面に見えている範囲の最低〜最高に合わせます（2D のみ）', () => layer.rangeWithin(view.viewExtent())), rangeWord = h('span');
  const sync = runAll(updates);

  updates.push(() => {
    const { classed } = style;
    method.sync(classed);
    smooth.forEach((node) => { node.hidden = classed; });
    [...steps, list].forEach((node) => { node.hidden = !classed; });
    loaded.hidden = !style.stops.length;
    ramp.value = style.ramp;
    preview.style.background = rampBackground(style, 'to right');
    own.hidden = isAsChosen(style);
    palette.value = own.hidden ? style.palette : OWN;
    reversed.checked = style.reversed;
    rangeWord.textContent = `${classed ? '自動分類する' : ''}${RANGES[kind] ?? '標高の範囲'}${style.unit && `（${style.unit}）`}`;
    inView.disabled = view.is3d;
  });
  return h('fieldset', {}, h('legend', {}, '塗り分け'), method.node, smooth, steps, numbers, list,
    h('label.check', {}, reversed, '色の並びを逆にする'),
    h('div.field', {}, rangeWord, h('div.pair', {}, limit('min', '最低'), '〜', limit('max', '最高'))),
    h('div.buttons', {}, range('最低〜最高', 'データ全体の最低〜最高に合わせます', () => [stats.min, stats.max]),
      range('2〜98%', '両端の 2% を除きます', () => [stats.low, stats.high]), inView));
}

/** ラスタの「シンボロジ」 → { nodes, sync }（style-form.js と同じ形） */
export function rasterForm(layer, project, view) {
  const { style, kind } = layer, updates = [], set = (changes) => project.setStyle(layer, changes);
  const card = kind === 'dcm' ? standCard(updates, layer, set, view) : null;
  const modes = segmented('表示', MODES, (mode) => set({ mode })), look = h('fieldset.plain', {}, modes.node);
  const color = colorFields(updates, layer, set, view);
  const light = h('fieldset', {}, h('legend', {}, '陰影'), [
    ['光の方角', 'azimuth', 0, 360, 5, (value) => `${value}°`],
    ['光の高さ', 'altitude', 10, 85, 5, (value) => `${value}°`],
    ['濃さ', 'strength', 0, 150, 5, percent, 100],
  ].map((spec) => slider(updates, style, set, spec)));
  updates.push(() => {
    const { mode, stands } = style;               // 森を立てている間は、森の色で塗るので、表示と塗り分けは選べない（光は、森にも効く）
    modes.sync(mode);
    look.disabled = stands;
    color.disabled = stands || mode === 'shade';
    light.disabled = !stands && mode === 'color';
  });

  const others = project.layers.filter((l) => l !== layer && l.type === 'dem' && l.kind === kind);
  const copy = others.length ? h('button', {
    type: 'button',
    onclick: () => others.forEach((other) => project.setStyle(other, { ...style, stands: other.style.stands })),
  }, `この見た目を、ほかの ${kind.toUpperCase()} にも適用`) : null;
  return { nodes: [card, look, color, light, copy].filter(Boolean), sync: runAll(updates) };
}
