/**
 * コマンドのボタンと、ツールバー。
 *  ツールバーは、いつも2段。段の数も高さも変わらないので、下の画面は動かない。段に入りきらないボタンは、右端の » の中に移る（折り返さない）。
 *  左端のつまみをドラッグすると、段の中でも、もう1つの段へも動かせる。「ビュー」→「ツールバー」や、右クリックで表示・非表示を切り替えられる（どちらもブラウザに覚えておく）。
 *  「マップ」と「レイアウト」では、出すツールバーが替わる（setPlace）。並びは、画面ごとに覚える。
 */
import { Emitter } from '../core/emitter.js';
import { getSetting, setSetting } from '../core/settings.js';
import { h } from './dom.js';
import { hold, isGrab } from './hold.js';
import { icon } from './icons.js';
import { menuItems, opensMenu } from './menu.js';

const KEY = 'toolbars';
const LINES = 2;                       // 段の数
const GAP = 4;                         // ツールバーとツールバーの間 px（css/layout.css の .toolbar-holder と同じ）

/** コマンドのボタン（絵の決まっていないコマンドは、文字だけ）。使える・使えない、オン・オフの表示は、いつもコマンドの状態に合う */
function commandButton(commands, id, selector) {
  const { icon: name, short, label } = commands.get(id);
  const button = h(selector, { type: 'button', title: commands.tooltip(id), onclick: () => commands.run(id) }, name && icon(name), h('span.button-label', {}, short ?? label));
  const refresh = () => {
    const { checked } = commands.get(id);
    button.disabled = !commands.isEnabled(id);
    if (checked) button.setAttribute('aria-pressed', String(checked()));
  };
  commands.on('refresh', refresh);
  refresh();
  return button;
}

/** アイコンだけのボタン（パネルの上の小さな列など） */
export const iconButton = (commands, id) => commandButton(commands, id, 'button.tool.mini');

/** 色の付いたボタン（パネルの中の、主な実行ボタン） */
export const mainButton = (commands, id) => commandButton(commands, id, 'button.primary');

/**
 * ボタンの1つ → { node（画面の部品）, item（» の中に移したときの、メニューの1行。書き方は js/ui/menu.js） }
 * コマンドの名前、null（区切り線）、{ id, menu }（右に ▾ が付き、ほかの選択肢を出すボタン）、{ label, icon, menu }（押すとメニューだけが開くボタン）、{ node, item }（縮尺の欄など。そのまま置く）
 */
function unitOf(commands, spec) {
  if (!spec) return { node: h('span.tool-divider', { role: 'separator' }), item: null };
  if (typeof spec === 'string') return { node: commandButton(commands, spec, 'button.tool'), item: spec };
  if (spec.node) return spec;
  const { id, menu } = spec, { label, icon: name } = id ? commands.get(id) : spec, items = () => menuItems(commands, menu), item = { label, icon: name, items: menu };
  if (!id) return { node: opensMenu(h('button.tool', { type: 'button', title: label }, icon(name), h('span.button-label', {}, label), h('span.tool-arrow', {}, '▾')), items), item };
  return { node: h('span.tool-split', {}, commandButton(commands, id, 'button.tool'), opensMenu(h('button.tool.tool-arrow', { type: 'button', title: `${label}：その他` }, '▾'), items)), item };
}

/** 'change'：並び・表示が変わった */
export class Toolbars extends Emitter {
  #bars = new Map();                   // 名前 → { title, node, units: [{ node, item }] }
  #lines = [];                         // 段 [{ node, holder（ツールバーを入れる所）, more（» のボタン）, spilled（» の中身） }]
  #first;                              // 初めの並び { 画面: [[名前…], [名前…]] }
  #place = 'map';                      // いまの画面（'map' か 'layout'）
  #rows;                               // いまの並び（#first と同じ形）
  #hidden;                             // 隠しているツールバーの名前
  #labels;

  /** specs = [{ id, title, buttons, named（ボタンの右に、いつも名前を出すか） }]、rows：初めの並び（どの画面の、どの段に、どの順で置くか） */
  constructor(host, commands, specs, rows) {
    super();
    this.host = host;
    this.#first = rows;
    for (const { id, title, buttons, named = false } of specs) {
      const grip = h('span.toolbar-grip', { title: `${title}（ドラッグで移動）` }), units = buttons.map((spec) => unitOf(commands, spec));
      const node = h(named ? 'div.toolbar.named' : 'div.toolbar', { role: 'toolbar', 'aria-label': title }, grip, units.map((unit) => unit.node));
      node.dataset.toolbar = id;
      this.#bars.set(id, { title, node, units });
      grip.addEventListener('pointerdown', (ev) => { if (isGrab(ev)) this.#drag(id, ev); });
    }
    this.#lines = Array.from({ length: LINES }, () => {
      const line = { holder: h('div.toolbar-holder'), spilled: [] };
      line.more = opensMenu(h('button.tool.toolbar-more', { type: 'button', title: '入りきらないボタン', 'aria-label': '入りきらないボタン' }, '»'), () => menuItems(commands, line.spilled));
      line.node = h('div.toolbar-line', {}, line.holder, line.more);
      return line;
    });
    host.append(...this.#lines.map(({ node }) => node));
    const { rows: saved, hidden = [], labels = false } = getSetting(KEY, {});
    this.#rows = Object.fromEntries(Object.entries(rows).map(([place, first]) => [place, settle(first, saved?.[place])]));
    this.#hidden = hidden.filter((id) => this.#bars.has(id));
    this.#labels = labels;
    this.#render();
    new ResizeObserver(() => this.#fit()).observe(host);
  }

  /** いまの画面で使うものの一覧 [{ id, title, shown }] */
  get list() { return this.#first[this.#place].flat().map((id) => ({ id, title: this.#bars.get(id).title, shown: !this.#hidden.includes(id) })); }
  /** ボタンの下に名前を出すか */
  get labels() { return this.#labels; }

  /** 画面が替わったとき：その画面のツールバーに入れ替える */
  setPlace(place) {
    this.#place = place;
    this.#render();
  }

  toggle(id) {
    this.#hidden = this.#hidden.includes(id) ? this.#hidden.filter((other) => other !== id) : [...this.#hidden, id];
    this.#commit();
  }

  toggleLabels() {
    this.#labels = !this.#labels;
    this.#commit();
  }

  reset() {
    this.#rows = structuredClone(this.#first);
    this.#hidden = [];
    this.#labels = false;
    this.#commit();
  }

  /** 変わった並びを、覚えて画面に出す */
  #commit() {
    setSetting(KEY, { rows: this.#rows, hidden: this.#hidden, labels: this.#labels });
    this.#render();
    this.emit('change');
  }

  #render() {
    this.host.classList.toggle('with-labels', this.#labels);
    this.#lines.forEach(({ holder }, k) => holder.replaceChildren(...this.#rows[this.#place][k].filter((id) => !this.#hidden.includes(id)).map((id) => this.#bars.get(id).node)));
    this.#fit();
  }

  /** 段ごとに、入りきらないボタンを、右端の » に移す */
  #fit() {
    for (const line of this.#lines) {
      const { holder, more } = line, bars = [...holder.children].map((node) => this.#bars.get(node.dataset.toolbar)), units = bars.flatMap((bar) => bar.units);
      [more, ...bars, ...units].forEach((part) => { (part.node ?? part).hidden = part === more; });          // いったん、すべて出して測る
      line.spilled = [];
      const ends = units.map(({ node }) => node.getBoundingClientRect().right);
      if (!units.length || ends.at(-1) <= holder.getBoundingClientRect().right + 0.5) continue;
      more.hidden = false;
      const limit = holder.getBoundingClientRect().right + 0.5;
      let count = ends.findIndex((end) => end > limit);
      while (count && !units[count - 1].item) count--;                                                        // 最後に区切り線だけが残らないように
      units.slice(count).forEach(({ node }) => { node.hidden = true; });
      for (const { title, node, units: own } of bars) {
        const away = own.filter((unit) => unit.node.hidden);
        node.hidden = away.length === own.length;
        if (away.length) line.spilled.push({ heading: title.replace(/ツールバー$/, '') }, ...away.map(({ item }) => item));
      }
    }
  }

  /** つまみをドラッグして動かす（途中でやめたら、元の並びに戻す） */
  #drag(id, start) {
    start.preventDefault();
    const place = this.#place, before = this.#rows[place];
    hold(start, {
      move: ({ clientX, clientY }) => {
        const next = this.#dropAt(id, clientX, clientY);
        if (JSON.stringify(next) === JSON.stringify(this.#rows[place])) return;
        this.#rows[place] = next;
        this.#render();
      },
      done: (placed) => {
        if (placed) { this.#commit(); return; }
        this.#rows[place] = before;
        this.#render();
      },
    });
  }

  /** id のツールバーを、画面の点 (x, y) に置いたときの並び。動かしているもの自身は、ないものとして数える（来た道によって、行き先が変わらないように） */
  #dropAt(id, x, y) {
    const k = this.#lines.findLastIndex(({ node }, i) => !i || y >= node.getBoundingClientRect().top), rows = this.#rows[this.#place].map((row) => row.filter((other) => other !== id));
    const { holder } = this.#lines[k], others = [...holder.children].filter((node) => node.dataset.toolbar !== id && !node.hidden), last = others.at(-1);
    let { left } = holder.getBoundingClientRect();
    const next = others.find(({ offsetWidth }) => { left += offsetWidth + GAP; return x < left - GAP - offsetWidth / 2; });
    rows[k].splice(next ? rows[k].indexOf(next.dataset.toolbar) : last ? rows[k].indexOf(last.dataset.toolbar) + 1 : rows[k].length, 0, id);
    return rows;
  }
}

/** 覚えている並び saved に、新しい版で増えたツールバーを、初めの並び first の1つ前のもののすぐ後ろに入れる。もうないものは除く */
function settle(first, saved) {
  if (!Array.isArray(saved) || saved.length !== first.length || !saved.every(Array.isArray)) return structuredClone(first);
  const known = first.flat(), rows = saved.map((row) => row.filter((id) => known.includes(id)));
  first.forEach((row, k) => row.forEach((id, i) => {
    if (rows.flat().includes(id)) return;
    const at = i ? rows.find((other) => other.includes(row[i - 1])) : null;
    if (at) at.splice(at.indexOf(row[i - 1]) + 1, 0, id); else rows[k].unshift(id);
  }));
  return rows;
}
