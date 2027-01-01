/**
 * 計測結果：地物情報でクリックした地物（なければ、最後に選んだ地物）の、地形計測の結果と属性。余裕率・最大勾配の区間の設定も持つ。
 *  地物情報で見ている地物（found）と、選択（core/selection.js）は別のもの。見るだけなら、選択は変わらない。
 *  知らせる出来事：'found'（地物情報の新しい結果。パネルを開いて見せる）、'change'（内容の更新）、'settings'（余裕率・区間の変更）
 */
import { measureShape } from '../analysis/measure.js';
import { toLonLat } from '../core/crs.js';
import { Emitter } from '../core/emitter.js';
import { clamp, num } from '../core/format.js';
import { getSetting, setSetting } from '../core/settings.js';
import { GEOMETRY_NAMES } from '../layers/vector-layer.js';
import { copyRows } from './clipboard.js';
import { option, table } from './dialog.js';
import { h } from './dom.js';
import { degrees, meters, resultRows } from './measure-rows.js';

const SPANS = [1, 5, 10, 20];          // 最大勾配を見る区間 m
const MARGIN = { min: 0, max: 50 };    // 余裕率のスライダーの範囲 ％（数字の入力なら 200 まで）
const MARGIN_LIMIT = 200;
const DEFAULTS = { margin: 10, span: 5 };

export class Results extends Emitter {
  settings = { ...DEFAULTS, ...getSetting('measure', {}) };
  found = null;                        // 地物情報で見ている地物 { layer, feature }
  #hits = [];                          // クリックした所で重なっていた地物 [{ layer, feature }]（found は、そのうちの1つ）
  #spot = null;                        // 地物がなかったときの、クリックした地点
  #chosen = null;                      // 最後に選んだ地物（選び直したかを見分けるため）

  constructor(project, view, selection) {
    super();
    Object.assign(this, { project, view, selection });
    selection.on('change', () => {
      const { current } = selection;
      if (current && current !== this.#chosen) this.#look([], null);      // 新しく選んだら、そちらを見せる
      this.#chosen = current;
      this.emit('change');
    });
    project.on('ground', () => this.emit('change'));
    project.on('data', () => { if (this.found) this.#check(); });
    project.on('layers', () => {
      if (!project.layers.length) this.#spot = null;
      this.#check();
    });
  }

  #look(hits, spot, found = hits[0] ?? null) { Object.assign(this, { found }); this.#hits = hits; this.#spot = spot; }

  /** 見ている地物が、レイヤごと取り除かれたり、消されたりしていたら、見るのをやめる */
  #check() {
    const isThere = ({ layer, feature }) => this.project.layers.includes(layer) && layer.features.includes(feature), hits = this.#hits.filter(isThere);
    if (hits.length < this.#hits.length) this.#look(hits, this.#spot, hits.includes(this.found) ? this.found : null);
    this.emit('change');
  }

  /** 計測の設定を変える */
  set(changes) {
    Object.assign(this.settings, changes);
    setSetting('measure', this.settings);
    this.emit('settings');
  }

  /** .ygis に記録された設定に戻す */
  restore({ margin, span } = {}) {
    this.set({ margin: clamp(+margin || 0, 0, MARGIN_LIMIT), span: SPANS.includes(span) ? span : DEFAULTS.span });
  }

  /** 「地物情報」でクリックした所の結果を見せる。hits：重なっていた地物、point：クリックした地点 */
  show(hits, point) {
    this.#look(hits, hits.length ? null : point);
    this.emit('found');
  }

  /** 「計測結果」に表示する部品 */
  body() {
    const { found, selection: { layer, current, features } } = this;
    if (found) return this.#featureBody(found.layer, found.feature, 1);
    if (this.#spot) return this.#spotBody(this.#spot);
    if (current) return this.#featureBody(layer, current, features.size);
    return [];
  }

  #spotBody({ e, n }) {
    const { project } = this, [lon, lat] = toLonLat(project.epsg, e, n), tree = project.treeAt(e, n), { terrain } = project;
    return [table([
      ['使った DEM', terrain.name], ['標高', meters(terrain.valueAt(e, n))], ['傾斜', degrees(terrain.slopeAt(e, n))],
      ...(tree === null ? [] : [['樹高', meters(tree)]]),
      ['X（東）', num(e, 2)], ['Y（北）', num(n, 2)], ['北緯・東経', `${lat.toFixed(7)}, ${lon.toFixed(7)}`],
    ], 'table.info')];
  }

  #featureBody(layer, feature, count) {
    const { project: { terrain }, view, settings } = this, { geometry } = layer, number = layer.features.indexOf(feature) + 1;
    const chooser = this.#hits.length > 1 ? h('select', { 'aria-label': '重なっている地物', onchange: () => {
      this.found = this.#hits[+chooser.value];
      this.emit('change');
    } }, this.#hits.map((hit, i) => option(i, `${i + 1}/${this.#hits.length}　${hit.layer.name} の ${hit.layer.features.indexOf(hit.feature) + 1} 番`, hit.feature === feature))) : null;
    const title = h('p.result-title', {}, geometry ? h('span.swatch', { style: `background:${layer.colorOf(feature)}` }) : null, h('strong', {}, layer.name), geometry ? ` ${GEOMETRY_NAMES[geometry]} ${number} 番` : ` ${number} 行目`);
    const attributes = layer.fields.map(({ name }, k) => [name, String(feature.values[k] ?? '')]);
    const attributeNodes = [h('h3', {}, '属性'), attributes.length ? table(attributes, 'table.info') : h('p.small', {}, '属性がありません。')];
    if (!geometry) return [title, ...attributeNodes];                 // 表の行
    if (!feature.shape) return [title, h('p.small', {}, '図形がありません。'), ...attributeNodes];

    const result = measureShape(geometry, feature.shape, terrain, settings.span), rows = [['使った DEM', terrain.name], ...resultRows(result)];
    const notes = count > 1 ? [`選択中の ${count} 件のうち、最後に選んだ地物の値です。`] : [];
    if (result.parts > 1) notes.push(geometry === 'point' ? `${result.parts} 個の点のうち、1つ目の値です。` : `離れた ${result.parts} つの部分の合計です。`);
    if (!terrain.exists) notes.push('斜距離・斜面積・勾配の計算には、DEM が必要です。');
    else if (result.missing > 0.001) notes.push(result.missing > 0.999 ? 'DEM の範囲外です。' : `${num(Math.max(0.1, result.missing * 100), 1)}% は DEM の範囲外のため、水平として計算しています。`);

    const shownRows = rows.map(([name, text]) => [name, name === '最大勾配' ? h('span.with-select', {}, text, this.#spanChooser()) : text]);
    const buttons = h('div.buttons', {},
      h('button', { type: 'button', onclick: () => view.zoomTo(feature.box) }, 'この地物にズーム'),
      h('button', { type: 'button', onclick: () => copyRows([...rows, ...attributes]) }, '値をコピー'));
    return [
      chooser, title, table(shownRows, 'table.info.measured'),
      notes.length ? h('p.small', {}, notes.join('\n')) : null,
      geometry === 'point' || !terrain.exists ? null : this.#marginBox(result), buttons, ...attributeNodes,
    ].filter(Boolean);
  }

  #spanChooser() {
    const chooser = h('select', { title: '最大勾配を見る区間の長さ', 'aria-label': '最大勾配を見る区間',
      onchange: () => { this.set({ span: +chooser.value }); this.emit('change'); } }, SPANS.map((value) => option(value, `${value} m 区間`, value === this.settings.span)));
    return chooser;
  }

  /** 余裕率のスライダーと、上乗せした目安の値 */
  #marginBox(result) {
    const targets = result.kind === 'line' ? [['斜距離', result.slope, 'm', 1]]
      : [['斜面積', result.slope, '㎡', 1], ['斜周囲長', result.perimeter.slope, 'm', 1]];
    const outputs = targets.map(() => h('td'));
    const slider = h('input', { type: 'range', ...MARGIN, step: 1, 'aria-label': '余裕率', oninput: () => change(slider.valueAsNumber) });
    const input = h('input', { type: 'number', min: 0, max: MARGIN_LIMIT, step: 1, 'aria-label': '余裕率（%）', oninput: () => { if (input.value) change(input.valueAsNumber, true); }, onchange: () => sync() });
    const sync = (typing) => {
      const { margin } = this.settings;
      slider.value = margin;
      if (!typing) input.value = margin;
      targets.forEach(([, value, unit, digits], i) => { outputs[i].textContent = value === null ? '—' : `${num(value * (1 + margin / 100), digits)} ${unit}`; });
    };
    const change = (value, typing = false) => { this.set({ margin: clamp(value, 0, MARGIN_LIMIT) }); sync(typing); };
    sync();
    return h('fieldset', {}, h('legend', {}, '余裕率を加えた目安'),
      h('div.margin', {}, h('span', {}, '余裕率 ＋'), slider, input, '%'),
      h('table.info.measured', {}, targets.map(([label], i) => h('tr', {}, h('th', {}, `${label} の目安`), outputs[i]))));
  }
}
