/**
 * 属性テーブル：1つのレイヤの、すべての地物の属性の一覧。地図と同じ「選択」を見るので、どちらで選んでも、もう一方がそろって変わる。
 *  画面に見えている行だけを作るので、何万件あっても軽い。編集中のレイヤでは、セルをダブルクリックして書き換えたり、式でまとめて計算したりできる。
 */
import { evaluator } from '../analysis/evaluate.js';
import { chosenEncoding, encodingChoices, encodingObstacle, setEncoding } from '../app/layer-encoding.js';
import { byName, num } from '../core/format.js';
import { meetsBox } from '../core/geometry.js';
import { explain, Problem } from '../core/problem.js';
import { inTurns } from '../core/turns.js';
import { ENCODINGS } from '../io/text.js';
import { hasRows } from '../layers/layer-node.js';
import { isNumeric } from '../layers/vector-layer.js';
import { option } from './dialog.js';
import { h } from './dom.js';
import { partsButton } from './expression-parts.js';
import { fieldInput, fitValue, showValue } from './field-input.js';
import { icon } from './icons.js';
import { opensMenu } from './menu.js';
import { notify } from './messages.js';
import { iconButton } from './toolbar.js';

const ROW = 25;                        // 1行の高さ px（panels.css の .table-row と同じ）
const SPARE = 8;                       // 見えている範囲の上下に、余分に作っておく行の数
const SAMPLE = 60;                     // 列の幅を決めるために調べる行の数
const SETTLE_MS = 200;                 // 地図を動かし終えてから、「地図に見えている地物」を調べ直すまでの時間
const TOOLS = ['toggleEdit', 'saveEdits', null, 'draw', 'deleteFeatures', 'cutFeatures', 'copyFeatures', 'pasteFeatures', null, 'searchValues', 'selectAll', 'selectInvert', 'clearSelection', 'zoomSelection', null, 'addField', 'removeField', 'layerLabels'];
const FILTERS = { all: 'すべての地物を表示', chosen: '選択地物のみ表示', view: '地図に見えている地物のみ表示' };
const SAMPLES = [['小数2けたに丸める', 'round( , 2)'], ['ha にする（÷ 10000）', ' / 10000'], ['条件で分ける', "if( > 0, 'はい', 'いいえ')"], ['空欄を 0 とみなす', 'coalesce( , 0)'], ['文字をつなぐ', " || '-' || "]];

export class AttributeTable {
  #layer = null;
  #rows = [];                          // 並べ替え・しぼり込みをしたあとの地物
  #numbers = new Map();                // 地物 → 元の番号（1から）
  #sort = { column: -1, down: false };
  #filter = 'all';
  #anchor = null;                      // Shift でまとめて選ぶときの、始まりの行
  #editing = null;                     // 書き換え中のセル { feature, column, input }
  #own = false;                        // この表の中の操作で、選択を変えているところか
  #timer = 0;

  /** context = { project, view, selection, editor, commands, results, begin } */
  constructor(context) {
    Object.assign(this, context);
    const { project, selection, editor, commands, view } = this;
    this.head = h('div.table-head', { role: 'row' });
    this.body = h('div.table-body');
    this.scroller = h('div.table-scroll', { tabIndex: 0, role: 'grid', 'aria-label': '属性の一覧', onscroll: () => { this.#finishEdit(true); this.#paint(); } }, this.head, this.body);
    this.filterName = h('span.button-label');
    this.filterButton = opensMenu(h('button.with-icon', { type: 'button' }, icon('filter'), this.filterName, h('span.tool-arrow', {}, '▾')), () => Object.entries(FILTERS)
      .map(([id, label]) => ({ label, checked: id === this.#filter, disabled: id === 'view' && view.is3d, hint: id === 'view' ? '2D のみ' : '', run: () => this.#setFilter(id) })));
    this.encodingName = h('span.button-label');
    this.encodingButton = opensMenu(h('button.with-icon', { type: 'button' }, this.encodingName, h('span.tool-arrow', {}, '▾')), () => [{ note: '文字が化けているときに、選び直します' }, ...encodingChoices(this.#layer)
      .map(([id, label]) => ({ label, checked: id === chosenEncoding(this.#layer), run: () => setEncoding(this.#layer, id, this) }))]);
    this.foot = h('div.table-foot', {}, this.filterButton, this.encodingButton);
    this.node = h('div.attribute-table', {}, h('div.panel-tools', {}, TOOLS.map((id) => (id ? iconButton(commands, id) : h('span.divider')))), this.#buildCalculator(), this.scroller, this.foot);

    this.body.addEventListener('click', (ev) => this.#click(ev));
    this.body.addEventListener('dblclick', (ev) => this.#edit(this.#cellAt(ev)));
    this.scroller.addEventListener('keydown', (ev) => this.#key(ev));
    new ResizeObserver(() => this.#paint()).observe(this.scroller);
    selection.on('change', () => {
      if (this.#filter === 'chosen') this.#arrange(); else this.#paint();
      this.#showState();
      if (!this.#own && this.#isMine) this.#reveal(selection.current);
    });
    project.on('data', (data) => { if (data === this.#layer?.data) this.#arrange(); });
    project.on('layers', () => { if (this.#layer && !project.layers.includes(this.#layer)) this.show(null); else this.#showState(); });
    project.on('selection', () => { if (this.node.isConnected && hasRows(project.selected)) this.show(project.selected); });
    editor.on('change', () => { this.#showState(); this.#paint(); });
    view.on('mode', () => { if (view.is3d && this.#filter === 'view') this.#setFilter('all'); });
    view.on('view', () => {
      if (this.#filter !== 'view') return;
      clearTimeout(this.#timer);
      this.#timer = setTimeout(() => { if (this.#filter === 'view') this.#arrange(); }, SETTLE_MS);
    });
    this.show(null);
  }

  /** パネルのタイトル（QGIS の属性テーブルと同じ形） */
  get title() {
    if (!this.#layer) return '属性テーブル';
    return `${this.#layer.name} — 地物数合計: ${num(this.#layer.features.length)}, フィルタ: ${num(this.#rows.length)}, 選択: ${num(this.#isMine ? this.selection.features.size : 0)}`;
  }

  get #isMine() { return !!this.#layer && this.selection.layer?.data === this.#layer.data; }
  get #editable() { return !!this.#layer && this.editor.layer?.data === this.#layer.data; }

  /** レイヤの表を出す（null で空にする） */
  show(layer) {
    const same = this.#layer === layer;
    this.#layer = layer;
    this.scroller.hidden = this.foot.hidden = !layer;
    if (!same) {
      this.#sort = { column: -1, down: false };
      this.scroller.scrollTop = 0;
    }
    this.#arrange();
    if (layer && this.#isMine) this.#reveal(this.selection.current);
  }

  #setFilter(id) {
    this.#filter = id;
    this.scroller.scrollTop = 0;
    this.#arrange();
  }

  /** タイトルの件数、しぼり込みの名前、計算の行を、いまの状態に合わせる */
  #showState() {
    this.onTitle?.(this.title);
    this.filterName.textContent = FILTERS[this.#filter];
    this.filterButton.setAttribute('aria-pressed', String(this.#filter !== 'all'));
    const encoding = this.#layer?.data.encoding, obstacle = encoding && encodingObstacle(this.#layer);
    this.encodingButton.hidden = !encoding;
    this.encodingName.textContent = `文字コード：${ENCODINGS[encoding]}`;
    Object.assign(this.encodingButton, { disabled: !!obstacle, title: obstacle || '属性の文字コードを選び直す' });
    const fields = this.#editable ? this.#layer.fields : [], names = fields.map(({ name }) => name).join('\n');
    this.calculator.hidden = !fields.length;
    if (names !== this.shownNames) {
      const { value } = this.target;
      this.target.replaceChildren(...fields.map(({ name }) => option(name, name, name === value)));
      this.shownNames = names;
    }
    this.updateAll.textContent = this.#filter === 'all' ? 'すべて更新' : 'フィルタした地物を更新';
    this.updateChosen.disabled = !this.#isMine || !this.selection.features.size;
  }

  /** 並べ替えとしぼり込みをし直す */
  #arrange() {
    const layer = this.#layer;
    this.#finishEdit(false);
    if (!layer) { this.#rows = []; this.#showState(); return; }
    this.#numbers = new Map(layer.features.map((feature, i) => [feature, i + 1]));
    const { column, down } = this.#sort, seen = this.#filter === 'view' ? this.view.viewExtent() : null;
    const test = { all: () => true, chosen: (f) => this.#isMine && this.selection.features.has(f), view: (f) => !!f.shape && (!seen || meetsBox(layer.geometry, f.shape, f.box, seen)) }[this.#filter];
    const compare = (a, b) => (typeof a === 'number' && typeof b === 'number' ? a - b : byName(showValue(a), showValue(b)));
    this.#rows = layer.features.filter(test);
    if (column >= 0) {
      this.#rows.sort((p, q) => {                 // 空欄は、いつも最後
        const a = p.values[column] ?? null, b = q.values[column] ?? null;
        return a === null || b === null ? (a === null) - (b === null) : compare(a, b) * (down ? -1 : 1);
      });
    }
    this.#layout();
    this.#paint();
    this.#showState();
  }

  /** 見出しと、列の幅 */
  #layout() {
    const { fields, features } = this.#layer, step = Math.max(1, Math.floor(features.length / SAMPLE));
    const sample = features.filter((_, i) => i % step === 0);
    const lengthOf = (text) => [...text].reduce((sum, char) => sum + (char > '\u00ff' ? 2 : 1), 0);
    this.widths = fields.map(({ name }, k) => Math.min(300, Math.max(64, 26 + 7.2 * Math.max(lengthOf(name) + 2, ...sample.map((f) => lengthOf(showValue(f.values[k])))))));
    const { column, down } = this.#sort;
    this.head.replaceChildren(h('span.table-number', {}, 'No.'), ...fields.map(({ name }, k) => h('button.table-cell', {
      type: 'button', style: `width:${this.widths[k]}px`, title: name, onclick: () => this.#sortBy(k),
    }, `${name}${k === column ? (down ? ' ▼' : ' ▲') : ''}`)));
    this.body.style.height = `${this.#rows.length * ROW}px`;
    this.body.style.width = this.head.style.width = `${64 + this.widths.reduce((a, b) => a + b, 0)}px`;
  }

  #sortBy(column) {
    const same = this.#sort.column === column;
    this.#sort = same && this.#sort.down ? { column: -1, down: false } : { column, down: same };
    this.#arrange();
  }

  /** 見えている範囲の行を作る */
  #paint() {
    if (!this.#layer || this.#editing) return;          // 書き換え中のセルは、作り直さない
    const { features } = this.selection, { fields } = this.#layer;
    const first = Math.max(0, Math.floor(this.scroller.scrollTop / ROW) - SPARE), last = Math.min(this.#rows.length, first + Math.ceil(this.scroller.clientHeight / ROW) + SPARE * 2);
    const cellOf = (feature, field, k) => {
      const value = feature.values[k] ?? null, text = showValue(value);
      return h(value === null ? 'span.table-cell.null' : isNumeric(field) ? 'span.table-cell.right' : 'span.table-cell', { role: 'gridcell', style: `width:${this.widths[k]}px`, title: text || '空欄' }, value === null ? 'NULL' : text);
    };
    this.body.classList.toggle('editable', this.#editable);
    this.body.replaceChildren(...this.#rows.slice(first, last).map((feature, i) => {
      const selected = this.#isMine && features.has(feature);
      const row = h(selected ? 'div.table-row.selected' : 'div.table-row', { role: 'row', 'aria-selected': String(selected), style: `top:${(first + i) * ROW}px` },
        h('span.table-number', {}, String(this.#numbers.get(feature))), fields.map((field, k) => cellOf(feature, field, k)));
      row.dataset.index = first + i;
      return row;
    }));
  }

  /** 地物の行が見える所まで動かす */
  #reveal(feature) {
    const index = this.#rows.indexOf(feature), { scroller } = this;
    if (index < 0) return;
    const top = index * ROW, height = scroller.clientHeight - this.head.offsetHeight;
    if (top < scroller.scrollTop || top + ROW > scroller.scrollTop + height) scroller.scrollTop = Math.max(0, top - height / 2);
  }

  // ---- 選択 ----

  #select(features) {
    this.#own = true;
    this.selection.set(this.#layer, features);
    this.#own = false;
  }

  #click(ev) {
    const row = ev.target.closest('.table-row');
    if (!row || ev.target.closest('input, select')) return;
    const index = +row.dataset.index, feature = this.#rows[index];
    if (ev.shiftKey && this.#anchor !== null) this.#select(this.#rows.slice(Math.min(this.#anchor, index), Math.max(this.#anchor, index) + 1));
    else {
      this.#anchor = index;
      const already = this.#isMine ? [...this.selection.features] : [];
      if (ev.ctrlKey || ev.metaKey) this.#select(already.includes(feature) ? already.filter((f) => f !== feature) : [...already, feature]);
      else if (already.length !== 1 || already[0] !== feature) this.#select([feature]);
    }
  }

  #key(ev) {
    if (ev.target.closest('input, select')) return;
    if ((ev.ctrlKey || ev.metaKey) && !ev.shiftKey && ev.key.toLowerCase() === 'a') this.#select(this.#rows);
    else if (ev.key === 'ArrowUp' || ev.key === 'ArrowDown') {
      const now = this.#isMine ? this.#rows.indexOf(this.selection.current) : -1;
      const next = Math.min(this.#rows.length - 1, Math.max(0, now + (ev.key === 'ArrowUp' ? -1 : 1)));
      if (!this.#rows[next]) return;
      this.#anchor = next;
      this.#select([this.#rows[next]]);
      this.#reveal(this.#rows[next]);
    } else return;
    ev.preventDefault();
    ev.stopPropagation();
  }

  // ---- 書き換え ----

  #cellAt(ev) {
    const cell = ev.target.closest('.table-row .table-cell');
    if (!cell || ev.target.closest('input, select')) return null;
    const row = cell.closest('.table-row');
    return { feature: this.#rows[+row.dataset.index], column: [...row.children].indexOf(cell) - 1 };
  }

  #edit(at) {
    if (!at) return;
    if (!this.#editable) {
      if (this.#layer.type === 'table') notify('info', '表のレイヤは、書き換えられません', '元のファイルを直してから、開き直してください。');
      else notify('info', '編集モードではありません', '「編集モード切替」を押してから、書き換えてください。');
      return;
    }
    this.#finishEdit(true);
    const { feature, column } = at, field = this.#layer.fields[column], { node: input, read } = fieldInput(field, feature.values[column]);
    const cell = this.body.querySelector(`[data-index="${this.#rows.indexOf(feature)}"]`)?.children[column + 1];
    if (!cell) return;
    cell.replaceChildren(input);
    cell.classList.add('editing');
    this.#editing = { feature, column, input, read };
    input.addEventListener('keydown', (ev) => {
      ev.stopPropagation();
      if (ev.isComposing) return;
      if (ev.key === 'Escape') this.#finishEdit(false);
      else if (ev.key === 'Enter') this.#finishEdit(true, [this.#rows.indexOf(feature) + 1, column]);
      else if (ev.key === 'Tab') this.#finishEdit(true, [this.#rows.indexOf(feature), column + (ev.shiftKey ? -1 : 1)]);
      else return;
      ev.preventDefault();
      if (!this.#editing) this.scroller.focus({ preventScroll: true });
    });
    input.addEventListener('blur', () => this.#finishEdit(true));
    input.focus();
    input.select?.();
  }

  /** 書き換えを終える。keep：値を採用するか、next：続けて書き換えるセル [行, 列] */
  #finishEdit(keep, next = null) {
    const editing = this.#editing;
    if (!editing) return;
    const { feature, column, input, read } = editing, result = keep ? read() : {};
    if (result.problem) {
      notify('warning', `${this.#layer.fields[column].name} に入れられない値です`, result.problem);
      setTimeout(() => input.focus());
      return;
    }
    this.#editing = null;
    if (keep) this.editor.setValues([feature], column, [result.value]);
    this.#paint();
    const row = next && this.#rows[next[0]];
    if (row && next[1] >= 0 && next[1] < this.#layer.fields.length) {
      this.#reveal(row);
      this.#paint();
      this.#edit({ feature: row, column: next[1] });
    }
  }

  // ---- フィールド計算（編集中だけ、表の上に出る） ----

  #buildCalculator() {
    this.target = h('select', { 'aria-label': '更新するフィールド', title: '更新するフィールド' });
    this.formula = h('input', { type: 'text', placeholder: '式（例：$斜面積 / 10000）', 'aria-label': '式', autocomplete: 'off', spellcheck: false,
      title: '数・\'文字\'・フィールド名・$計測値・関数・+ - * / が使えます', onkeydown: (ev) => { if (ev.key === 'Enter' && !ev.isComposing) this.#calculate(false); } });
    const parts = partsButton(this.formula, () => this.#layer, SAMPLES);
    this.updateAll = h('button', { type: 'button', onclick: () => this.#calculate(false) });
    this.updateChosen = h('button', { type: 'button', onclick: () => this.#calculate(true) }, '選択対象を更新');
    this.calculator = h('div.panel-tools.calculator', {}, icon('calculator'), this.target, '=', parts, this.formula, this.updateAll, this.updateChosen);
    return this.calculator;
  }

  /** 式を計算して、選んだフィールドに入れる。onlyChosen：選んだ地物だけか */
  async #calculate(onlyChosen) {
    const layer = this.#layer, { fields, features } = layer, numbers = this.#numbers, column = fields.findIndex(({ name }) => name === this.target.value), field = fields[column];
    const targets = onlyChosen ? features.filter((feature) => this.selection.features.has(feature)) : [...this.#rows];
    let valueOf;
    try {
      valueOf = evaluator(layer, this.formula.value, this.project.terrain, this.results.settings.span);
    } catch (error) {
      notify('warning', 'この式は計算できません', explain(error));
      return;
    }
    await this.begin('計算できませんでした', async (progress) => {
      const values = [];
      let unfit = 0;
      await inTurns(targets, (feature) => {
        const value = valueOf(feature, numbers.get(feature)), fitted = fitValue(value, field);
        if (fitted === null && value !== null) unfit++;
        values.push(fitted);
      }, progress, '計算しています');
      if (!this.#editable || layer !== this.#layer || layer.fields !== fields || layer.features !== features) throw new Problem('計算中にレイヤが変わったため、中止しました。');
      if (unfit && unfit === targets.length) {
        notify('warning', '値を変えていません', `計算結果が、どれも ${field.name} の型に合いません。`);
        return;
      }
      const count = this.editor.setValues(targets, column, values);
      notify(unfit ? 'warning' : 'success', `${field.name} を更新しました`, [`${num(targets.length)} 件中 ${num(count)} 件の値が変わりました。`, unfit > 0 && `フィールドの型に合わない ${num(unfit)} 件は、空欄にしました。`]);
    });
  }
}
