/**
 * パネルの置き場所（ドック）：画面の左・右・下と、地図の上に浮かせた窓。
 *  同じ場所に重ねたパネル（組）は、下のタブで切り替える。タイトルをつかんで動かすと、
 *   別の組の端 → その隣に並ぶ ／ 組の真ん中 → 重なってタブになる ／ 地図の上 → 浮いた窓になる ／ パネルのない側の端 → そこに固定される。
 *  動かしている間は、固定できる場所を点線で、放したときに入る所を青い枠で示す。Esc で取り消せる。
 *  タブは同じ幅で並び、列の中で左右に動かすと、順番が入れ替わる（列の外へ出すと、その組から外れる）。
 *  タイトルのダブルクリックか ⧉ で、浮かせる・戻す。どのパネルも閉じられ、「ビュー」→「パネル」で開き直せる。配置はブラウザに覚えておく。
 *  「レイアウト」のタブだけで使うパネル（パーツ一覧）は、「マップ」にいる間は片づけておき、戻ってきたら、前と同じ所に出す（setPlace）。
 */
import { clamp } from '../core/format.js';
import { Emitter } from '../core/emitter.js';
import { getSetting, setSetting } from '../core/settings.js';
import { $, h } from './dom.js';
import { hold, isGrab } from './hold.js';
import { icon } from './icons.js';
import { openMenu } from './menu.js';
import { makeSplitter } from './splitter.js';
import { placeWindow, resizeHandles } from './window-frame.js';

const KEY = 'docks';
const AREA_NAMES = { left: '左', right: '右', bottom: '下' };
const DRAG_PX = 6;                     // これだけ動かしたら、移動を始める
const TAB_SLACK = 18;                  // タブを並べ替えている間、列からこれだけ外れても、まだ列の中とみなす px（手ぶれで外れないように）
const EDGE = { side: 90, bottom: 0.25, bottomMax: 160 };              // パネルのない側へ移すとき、画面の端からこの幅（px。下は地図の高さに対する割合）に落とす
const OVERHANG = 80;                   // 浮いた窓を、画面の端からこれだけはみ出させたら、そちらへ固定する px
const INSERT = 0.25;                   // 組の端から、この割合までに落としたら隣に並べる（真ん中なら、重ねてタブにする）
const LEAST = { side: 200, panel: 70, bottom: 110, map: 240, float: [280, 150] };       // 小さくできる限度 px（浮いた窓は [幅, 高さ]）
const NARROW = 760;                    // これより狭い画面では、左右のドックを地図の上に重ねる

/** パネルの組。ids：重ねたパネル、active：見えているもの、size：並んだ組の中での大きさの割合 */
const stack = (ids, size = 1) => ({ ids, active: ids[0], size });

/** 初めの配置：左にレイヤ、右にブラウザとツールボックス（タブ）、その下にプロパティ。属性テーブルと断面図は、開いたときに下に出る */
const initial = () => ({
  docks: { left: [stack(['layers'])], right: [stack(['browser', 'toolbox'], 0.42), stack(['properties'], 0.58)], bottom: [] },
  floats: [],                          // 浮いた窓 { …組, box: { x, y, w, h } }（後ろほど手前）
  sizes: { left: 300, right: 320, bottom: 280 }, hidden: { left: false, right: false },
  last: {},                            // 閉じたり浮かせたりする前にあった所 { area（閉じたとき。'float' もある）・home（浮かせたとき）, box, beside（重なっていた相手）, slot（何番目のタブだったか）, index・share（重なっていなかったとき：側の中の何番目で、どれだけの割合を占めていたか） }
  closed: [],                          // 決まった画面だけで使うパネルのうち、使う人が閉じたもの（その画面に戻っても、開かない）
});

const totalSize = (list) => list.reduce((sum, { size }) => sum + size, 0), averageSize = (list) => (list.length ? totalSize(list) / list.length : 1);

export class Docks extends Emitter {
  #panels = new Map();                 // 名前 → { title, text（いまのタイトル）, home, starts, place, beside, body, onClose }
  #place = 'map';                      // いまの画面（'map' か 'layout'）
  #state = initial();
  #areas = {};
  #frames = new Map();                 // 組 → 画面の要素
  #letGo = null;                       // 動かしているパネルを放す（取り消す）関数

  /** main：左右と真ん中を入れる要素、center：地図と下のドックを入れる要素 */
  constructor(main, center) {
    super();
    Object.assign(this, { main, center });
    for (const area of ['left', 'right', 'bottom']) this.#areas[area] = h(`aside.dock.dock-${area}`, { 'aria-label': `${AREA_NAMES[area]}のパネル` });
    const edge = (area) => makeSplitter(area === 'bottom' ? 'y' : 'x', `${AREA_NAMES[area]}のパネルの大きさ`, () => this.#resizeArea(area));
    this.edges = { left: edge('left'), right: edge('right'), bottom: edge('bottom') };
    this.tabs = Object.fromEntries(['left', 'right'].map((side) => [side, h(`button.dock-tab.dock-tab-${side}`, { type: 'button', onclick: () => this.toggleSide(side) }, icon('chevron'))]));
    main.prepend(this.#areas.left, this.edges.left);
    main.append(this.edges.right, this.#areas.right);
    center.append(this.edges.bottom, this.#areas.bottom);
    $('map').append(this.tabs.left, this.tabs.right);
    window.addEventListener('resize', () => this.#fit());
  }

  /** パネルを登録する。home：初めの置き場所（'left' 'right' 'bottom'）、starts：起動したとき、前に開いていれば開くか、place：使う画面（省くと、どちらでも使う）、beside：初めて開いたときに、重ねてタブにする相手、onClose()：閉じたとき */
  define(id, { title, body, home, starts = true, place = null, beside, onClose }) {
    const holder = h('div.panel-body', { role: 'tabpanel', 'aria-label': title }, body);
    holder.dataset.panel = id;
    this.#panels.set(id, { title, text: title, home, starts, place, beside, body: holder, onClose });
  }

  /** タイトルの文字を変える（タブとメニューには、登録したときの名前を出す） */
  setTitle(id, text) {
    const panel = this.#panels.get(id), frame = this.#frames.get(this.#find(id)?.stack);
    panel.text = text;
    if (frame?.dataset.active === id) frame.querySelector('.panel-name').textContent = text;
  }

  /** すべて登録し終えたら、覚えている配置で並べる */
  open() {
    const saved = getSetting(KEY, null), base = initial();
    if (saved) {
      this.#state = { ...base, ...saved, docks: { ...base.docks, ...saved.docks }, sizes: { ...base.sizes, ...saved.sizes }, hidden: { ...base.hidden, ...saved.hidden } };
      const seen = new Set();
      for (const list of this.#lists) for (const each of list) {
        each.ids = each.ids.filter((id) => this.#panels.has(id) && !seen.has(id) && seen.add(id));
        if (!each.ids.includes(each.active)) [each.active] = each.ids;
      }
      this.#prune();
      // 表と断面図は、見る相手がまだ決まっていないので、閉じた状態で始める。別の画面だけで使うパネルも、片づけておく
      for (const [id, panel] of this.#panels) if ((!panel.starts || !this.#isUsable(panel)) && this.isOpen(id)) this.#take(id);
    }
    if (innerWidth <= NARROW) this.#state.hidden = { left: true, right: true };
    this.#render();
  }

  /** 初めの配置に戻す（開いている表や断面図は、下に置く） */
  reset() {
    const extra = [...this.#panels].filter(([id, { starts }]) => !starts && this.isOpen(id)).map(([id]) => id);
    this.#state = initial();
    if (extra.length) this.#state.docks.bottom = [stack(extra)];
    this.setPlace(this.#place);
  }

  /** 画面が替わったとき：その画面だけで使うパネルを出し、別の画面のものを片づける */
  setPlace(place) {
    this.#place = place;
    for (const [id, panel] of this.#panels) {
      if (!panel.place) continue;
      if (!this.#isUsable(panel)) { if (this.isOpen(id)) this.#take(id); } else if (!this.isOpen(id) && !this.#state.closed.includes(id)) this.#restore(id);
    }
    this.#commit();
  }

  #isUsable({ place }) { return !place || place === this.#place; }

  /** いまの画面で使うものの一覧 [{ id, title, shown }]（表示の切り替えのメニュー用） */
  get list() { return [...this.#panels].filter(([, panel]) => this.#isUsable(panel)).map(([id, { title }]) => ({ id, title, shown: this.isOpen(id) })); }

  get #lists() { return [...Object.values(this.#state.docks), this.#state.floats]; }

  /** パネルの入っている所 { area（浮いていれば 'float'）, list, index, stack } */
  #find(id) {
    for (const [area, list] of [...Object.entries(this.#state.docks), ['float', this.#state.floats]]) {
      const index = list.findIndex(({ ids }) => ids.includes(id));
      if (index >= 0) return { area, list, index, stack: list[index] };
    }
    return null;
  }

  isOpen(id) { return !!this.#find(id); }
  isShown(side) { return this.#state.docks[side].length > 0 && !this.#state.hidden[side]; }
  /** いま画面に見えているか（隠れたタブや、隠した側にあるものは見えていない） */
  isVisible(id) {
    const at = this.#find(id);
    return !!at && at.stack.active === id && !this.#state.hidden[at.area];
  }

  /** パネルを開いて、見える状態にする */
  show(id) {
    if (!this.isOpen(id)) this.#restore(id);
    this.#state.closed = this.#state.closed.filter((other) => other !== id);
    const { area, list, stack: found } = this.#find(id);
    found.active = id;
    if (area === 'float') list.push(...list.splice(list.indexOf(found), 1)); else if (area !== 'bottom') this.#unhide(area);
    this.#commit();
  }

  toggle(id) { if (this.isVisible(id)) this.close(id); else this.show(id); }

  close(id) {
    const { place, onClose } = this.#panels.get(id);
    this.#take(id);
    if (place) this.#state.closed.push(id);
    this.#commit();
    onClose?.();
  }

  /** 閉じる前の所に戻す。重なっていた相手がまだ同じ側にいれば、その組に入れる。いなければ、前と同じ順番・同じ割合の大きさで並べる */
  #restore(id) {
    const panel = this.#panels.get(id), { area = panel.home, box, beside, slot = Infinity, index = Infinity, share } = this.#state.last[id] ?? { beside: panel.beside }, friend = beside && this.#find(beside);
    if (area === 'float') { this.#state.floats.push({ ...stack([id]), box }); return; }
    if (friend?.area === area) { friend.stack.ids.splice(slot, 0, id); return; }
    const list = this.#state.docks[area], others = totalSize(list);
    list.splice(index, 0, stack([id], share && others ? others * share / (1 - share) : averageSize(list)));
  }

  /** パネルを抜く */
  #take(id) {
    const { area, list, index, stack: from } = this.#find(id), at = from.ids.indexOf(id), beside = from.ids.find((other) => other !== id);
    this.#state.last[id] = { area, box: from.box, beside, slot: at, ...(!beside && area !== 'float' && list.length > 1 && { index, share: from.size / totalSize(list) }) };
    from.ids.splice(at, 1);
    if (from.active === id) from.active = from.ids[Math.min(at, from.ids.length - 1)];
    this.#prune();
  }

  /** 空になった組を除く */
  #prune() { for (const list of this.#lists) list.splice(0, list.length, ...list.filter(({ ids }) => ids.length)); }

  toggleSide(side) {
    if (this.isShown(side)) this.#state.hidden[side] = true; else this.#unhide(side);
    this.#commit();
  }

  /** 狭い画面では、左右のどちらか一方だけを開く */
  #unhide(side) {
    this.#state.hidden[side] = false;
    if (innerWidth <= NARROW) this.#state.hidden[side === 'left' ? 'right' : 'left'] = true;
  }

  #save() { setSetting(KEY, this.#state); }

  /** 変わった配置を、覚えて画面に出す（パネルを動かしている途中なら、それは取り消す） */
  #commit() {
    this.#letGo?.();
    this.#save();
    this.#render();
    this.emit('change');
  }

  // ---- 並べる ----

  #render() {
    const kept = new Set(this.#lists.flat());
    for (const [each, frame] of this.#frames) if (!kept.has(each)) { frame.remove(); this.#frames.delete(each); }
    for (const [area, node] of Object.entries(this.#areas)) {
      const list = this.#state.docks[area], shown = list.length > 0 && !this.#state.hidden[area], parts = [];
      list.forEach((each, i) => {
        if (i) parts.push(makeSplitter(area === 'bottom' ? 'x' : 'y', 'パネルの境目', () => this.#resizeStacks(area, i)));
        const frame = this.#frameOf(each, area);
        frame.style.flex = `${each.size * 100} 1 0`;                  // 合計が 1 に届かないと、すき間が空く
        parts.push(frame);
      });
      // 中身の位置（スクロール）が失われないよう、並びが同じなら入れ直さない
      const frames = parts.filter((part) => part.dataset.active), now = [...node.children].filter((child) => child.dataset.active);
      if (node.children.length !== parts.length || frames.some((frame, i) => frame !== now[i])) node.replaceChildren(...parts);
      node.hidden = this.edges[area].hidden = !shown;
      const tab = this.tabs[area];
      if (tab) {
        tab.hidden = !list.length;
        tab.classList.toggle('closed', !shown);
        tab.title = shown ? `${AREA_NAMES[area]}のパネルを隠す` : `${AREA_NAMES[area]}のパネルを開く`;
      }
    }
    this.#state.floats.forEach((each, i) => {
      const frame = this.#frameOf(each, 'float');
      if (frame.parentNode !== document.body) document.body.append(frame);
      frame.style.flex = '';
      frame.style.zIndex = 20 + i;
    });
    this.#fit();
  }

  /** 組の枠（タイトル・中身・タブ）を作る・合わせる */
  #frameOf(each, area) {
    let frame = this.#frames.get(each);
    if (!frame) {
      const name = h('span.panel-name');
      const float = h('button.icon-button.panel-float', { type: 'button', onclick: () => this.#toggleFloat(each) }, icon('float'));
      const bar = h('h2.panel-title', {}, name, float, h('button.icon-button.panel-close', { type: 'button', title: '閉じる', onclick: () => this.close(each.active) }, icon('close')));
      frame = h('section.panel', {}, bar, h('div.panel-stack'), h('div.panel-tabs', { role: 'tablist' }),
        resizeHandles(LEAST.float, { read: () => each.box, write: (box) => { each.box = box; this.#fit(); }, done: () => this.#save() }));
      bar.addEventListener('pointerdown', (ev) => { if (!ev.target.closest('button') && isGrab(ev)) this.#startDrag(each, null, ev); });
      bar.addEventListener('dblclick', (ev) => { if (!ev.target.closest('button')) this.#toggleFloat(each); });
      bar.addEventListener('contextmenu', (ev) => { ev.preventDefault(); this.#openMenu(each.active, ev); });
      frame.addEventListener('pointerdown', () => this.#raise(each), true);
      this.#frames.set(each, frame);
    }
    const [bar, holder, tabs] = frame.children, floating = area === 'float', { text } = this.#panels.get(each.active);
    frame.dataset.active = each.active;
    frame.classList.toggle('floating', floating);
    frame.setAttribute('aria-label', this.#panels.get(each.active).title);
    bar.title = `ドラッグ：移動\nダブルクリック：${floating ? '画面の端に戻す' : '浮いた窓にする'}`;
    bar.querySelector('.panel-name').textContent = text;
    bar.querySelector('.panel-float').title = floating ? '画面の端に戻す' : '浮いた窓にする';
    const bodies = each.ids.map((id) => this.#panels.get(id).body);
    if (bodies.length !== holder.children.length || bodies.some((body) => body.parentNode !== holder)) holder.replaceChildren(...bodies);     // 順番だけの違いなら、入れ直さない
    bodies.forEach((body, i) => { body.hidden = each.ids[i] !== each.active; });
    tabs.hidden = each.ids.length < 2;
    tabs.replaceChildren(...(tabs.hidden ? [] : each.ids.map((id) => {
      const tab = h('button.panel-tab', { type: 'button', role: 'tab', 'aria-selected': String(id === each.active), title: this.#panels.get(id).title, onclick: () => { if (each.ids.includes(id)) this.show(id); } }, this.#panels.get(id).title);
      tab.dataset.tab = id;
      tab.addEventListener('pointerdown', (ev) => { if (isGrab(ev)) this.#startDrag(each, id, ev); });
      tab.addEventListener('contextmenu', (ev) => { ev.preventDefault(); this.#openMenu(id, ev); });
      return tab;
    })));
    return frame;
  }

  /** ドックと浮いた窓の大きさを、画面に収まるように決める（狭い画面で縮めた分は、広げたら戻る） */
  #fit() {
    const { sizes, floats } = this.#state, narrow = innerWidth <= NARROW;
    const limit = narrow ? innerWidth * 0.86 : Math.max(LEAST.side, (this.main.clientWidth - LEAST.map) / (this.isShown('left') && this.isShown('right') ? 2 : 1));
    for (const side of ['left', 'right']) this.#areas[side].style.width = `${clamp(sizes[side], LEAST.side, limit)}px`;
    this.#areas.bottom.style.height = `${clamp(sizes.bottom, LEAST.bottom, Math.max(LEAST.bottom, this.main.clientHeight - 140))}px`;
    for (const each of floats) {
      const frame = this.#frames.get(each);
      if (frame) placeWindow(frame, each.box);
    }
  }

  #resizeArea(area) {
    const { offsetWidth, offsetHeight } = this.#areas[area], start = area === 'bottom' ? offsetHeight : offsetWidth;
    const [least, most] = area === 'bottom' ? [LEAST.bottom, this.main.clientHeight - 140] : [LEAST.side, this.main.clientWidth * 0.6];
    return (delta) => {
      this.#state.sizes[area] = Math.round(clamp(start + (area === 'left' ? delta : -delta), least, Math.max(least, most)));
      this.#save();
      this.#fit();
    };
  }

  /** 並んだ組の境目を動かす */
  #resizeStacks(area, index) {
    const list = this.#state.docks[area], [before, after] = [list[index - 1], list[index]], frame = (each) => this.#frames.get(each);
    list.forEach((each) => { each.size = area === 'bottom' ? frame(each).offsetWidth : frame(each).offsetHeight; });
    const start = before.size, total = before.size + after.size;
    return (delta) => {
      before.size = clamp(start + delta, LEAST.panel, Math.max(LEAST.panel, total - LEAST.panel));
      after.size = total - before.size;
      list.forEach((each) => { frame(each).style.flex = `${each.size} 1 0`; });
      this.#save();
    };
  }

  // ---- 浮いた窓 ----

  /** 浮いた窓を、一番手前にする */
  #raise(each) {
    const { floats } = this.#state, at = floats.indexOf(each);
    if (at < 0 || at === floats.length - 1) return;
    floats.push(...floats.splice(at, 1));
    floats.forEach((other, i) => { this.#frames.get(other).style.zIndex = 20 + i; });
    this.#save();
  }

  /** 浮かせる・戻す。画面の端にある組は、見えているパネルだけを浮かせる */
  #toggleFloat(each) {
    if (this.#state.floats.includes(each)) {
      const { home: area = this.#panels.get(each.ids[0]).home, beside, slot } = this.#state.last[each.ids[0]] ?? {}, friend = beside && this.#find(beside);
      this.#move([...each.ids], each.active, friend?.area === area ? { area, into: friend.stack, slot } : { area, index: this.#state.docks[area].length });
    } else this.#float(each.active, this.#boxFor(each));
  }

  /** 浮かせたときの大きさと位置：いまの大きさをもとに、地図の上に置く */
  #boxFor(each) {
    const { width, height, left, top } = this.#frames.get(each).getBoundingClientRect(), map = $('map').getBoundingClientRect();
    const w = clamp(width, 380, 900), tall = clamp(height, 260, 520);
    return { x: Math.round(clamp(left - 40, map.left + 20, Math.max(map.left + 20, map.right - w - 20))), y: Math.round(clamp(top - 40, map.top + 20, Math.max(map.top + 20, map.bottom - tall - 20))), w: Math.round(w), h: Math.round(tall) };
  }

  /** id を、box の浮いた窓にする */
  #float(id, box) {
    const { area, stack: from } = this.#find(id), beside = from.ids.find((other) => other !== id);
    this.#take(id);
    this.#state.last[id] = { home: area === 'float' ? this.#panels.get(id).home : area, beside, slot: this.#state.last[id].slot };
    this.#state.floats.push({ ...stack([id]), box });
    this.#commit();
  }

  // ---- 移す ----

  /** ids を、target の所へ移す。into：重ねる組、slot：その何番目のタブにするか（なければ最後） */
  #move(ids, active, { area, index, into, slot = Infinity, box }) {
    const list = area === 'float' ? this.#state.floats : this.#state.docks[area], next = list[index];
    ids.forEach((id) => this.#take(id));
    if (into) into.ids.splice(slot, 0, ...ids);
    else {
      const at = next && list.includes(next) ? list.indexOf(next) : list.length;
      list.splice(at, 0, { ids, active, size: averageSize(list), box });
    }
    if (into) into.active = active;
    if (area === 'left' || area === 'right') this.#unhide(area);
    this.#commit();
  }

  /** タブを、同じ組の slot 番目へ動かす */
  #moveTab(each, id, slot) {
    each.ids.splice(slot, 0, ...each.ids.splice(each.ids.indexOf(id), 1));
    each.active = id;
    this.#commit();
  }

  #openMenu(id, ev) {
    const { area, stack: own } = this.#find(id), others = this.#lists.flat().filter(({ ids }) => !ids.includes(id)), at = own.ids.indexOf(id), last = own.ids.length - 1;
    openMenu([
      ...(last ? [{ label: 'タブを左へ', disabled: !at, run: () => this.#moveTab(own, id, at - 1) }, { label: 'タブを右へ', disabled: at === last, run: () => this.#moveTab(own, id, at + 1) }, null] : []),
      ...['left', 'right', 'bottom'].map((to) => ({ label: `画面の${AREA_NAMES[to]}へ移す`, disabled: to === area && this.#state.docks[to].length === 1 && this.#state.docks[to][0].ids.length === 1, run: () => this.#move([id], id, { area: to, index: this.#state.docks[to].length }) })),
      { label: '浮いた窓にする', disabled: area === 'float', run: () => this.#float(id, this.#boxFor(this.#find(id).stack)) },
      { label: '重ねてタブにする', disabled: !others.length, items: () => others.map((into) => ({ label: into.ids.map((other) => this.#panels.get(other).title).join('・'), run: () => this.#move([id], id, { area: this.#find(into.ids[0]).area, into }) })) },
      null, { label: '閉じる', icon: 'close', run: () => this.close(id) },
      null, { label: 'パネルを初めの配置に戻す', icon: 'refresh', run: () => this.reset() },
    ], ev.clientX, ev.clientY);
  }

  /**
   * タイトルやタブをつかんで動かす。
   * 画面の端にある組のタイトルなら見えているパネルだけ、タブ（id）ならそのパネルだけ（どちらも、半透明の写しが動く）、浮いた窓のタイトルなら窓ごと動く。
   * タブが、自分の組のタブの列の中にいる間は、順番の入れ替えになる
   */
  #startDrag(each, id, start) {
    const whole = !id && this.#state.floats.includes(each), ids = whole ? [...each.ids] : [id ?? each.active], active = whole ? each.active : ids[0];
    const frame = this.#frames.get(each), rect = frame.getBoundingClientRect(), size = whole ? each.box : this.#boxFor(each);
    const offset = { x: whole ? start.clientX - rect.left : Math.min(start.clientX - rect.left, size.w - 60), y: whole ? start.clientY - rect.top : Math.min(start.clientY - rect.top, 16) };
    const tabs = id && each.ids.length > 1 ? [...frame.querySelectorAll('.panel-tab')] : [];
    let shape = null, box = null, target = null, edges = [], slot = null;
    const mark = h('div.dock-mark', {}, h('span'));
    /** タブの列の上なら、何番目に入るか（列の外なら null） */
    const slotAt = (x, y) => {
      if (!tabs.length) return null;
      const { left, right, top, bottom } = tabs[0].parentNode.getBoundingClientRect(), inside = x > left - TAB_SLACK && x < right + TAB_SLACK && y > top - TAB_SLACK && y < bottom + TAB_SLACK;
      return inside ? clamp(Math.floor((x - left) / (right - left) * tabs.length), 0, tabs.length - 1) : null;
    };
    /** タブを、いまの行き先の順に見せる（null なら、もとの順） */
    const arrange = () => {
      const order = each.ids.filter((other) => other !== id);
      if (slot !== null) order.splice(slot, 0, id);
      tabs.forEach((tab) => { tab.style.order = slot === null ? '' : order.indexOf(tab.dataset.tab); tab.classList.toggle('moving', slot !== null && tab.dataset.tab === id); });
      frame.classList.toggle('drag-source', !whole && slot === null);
      if (!whole) shape.hidden = slot !== null;
    };
    const begin = () => {
      edges = this.#openEdges();
      shape = whole ? frame : h('div.dock-ghost', {}, h('div.panel-title', {}, this.#panels.get(active).title), h('div.dock-ghost-body'));
      if (!whole) Object.assign(shape.style, { width: `${size.w}px`, height: `${size.h}px` });
      frame.classList.toggle('dragged', whole);
      arrange();
      document.body.append(...edges.map(({ guide }) => guide), mark, ...(whole ? [] : [shape]));
    };
    const move = (ev) => {
      box = { x: Math.round(ev.clientX - offset.x), y: Math.round(ev.clientY - offset.y), w: size.w, h: size.h };
      Object.assign(shape.style, { left: `${box.x}px`, top: `${box.y}px` });
      slot = slotAt(ev.clientX, ev.clientY);
      arrange();
      target = slot === null ? this.#targetAt(ids, ev.clientX, ev.clientY, edges, whole ? box : null) : null;
      const { mark: place = null, label = '', into, guide: hot } = target ?? {};
      mark.hidden = !place;
      mark.classList.toggle('as-tab', !!into);
      mark.firstChild.textContent = label;
      mark.firstChild.hidden = !label;
      if (place) Object.assign(mark.style, Object.fromEntries(['left', 'top', 'width', 'height'].map((key) => [key, `${place[key]}px`])));
      shape.classList.toggle('docking', !!place);
      edges.forEach(({ guide }) => { guide.hidden = guide === hot || slot !== null; });
    };
    const done = (dropped) => {
      const to = slot;
      slot = null;
      arrange();
      [mark, ...edges.map(({ guide }) => guide), ...(whole ? [] : [shape])].forEach((node) => node?.remove());
      frame.classList.remove('dragged', 'docking', 'drag-source');
      if (dropped && to !== null) this.#moveTab(each, id, to);
      else if (dropped && target?.mark) this.#move(ids, active, target);
      else if (dropped && target && !whole) this.#float(active, box);
      else if (whole) {
        if (dropped) each.box = { ...box, x: clamp(box.x, 0, Math.max(0, innerWidth - box.w)), y: clamp(box.y, 0, Math.max(0, innerHeight - box.h)) };
        this.#save();
        this.#fit();
      }
    };
    this.#letGo = hold(start, { slack: DRAG_PX, begin, move, done });
  }

  /** パネルのない（または隠してある）側の、固定できる場所 [{ area, hit（この中に落としたら固定する範囲）, mark（固定したときの大きさ）, guide（点線の目印） }] */
  #openEdges() {
    const whole = this.main.getBoundingClientRect(), center = this.center.getBoundingClientRect(), { sizes } = this.#state;
    const free = ['left', 'right', 'bottom'].filter((area) => !this.isShown(area)), has = (area) => free.includes(area);
    const side = Math.min(EDGE.side, whole.width / 5), under = Math.min(EDGE.bottomMax, center.height * EDGE.bottom), width = (area) => Math.min(sizes[area], whole.width / 2), tall = Math.min(sizes.bottom, center.height * 0.6);
    const left = center.left + (has('left') ? side : 0), right = center.right - (has('right') ? side : 0);
    // 左右を先に見る。目印は端のせまい範囲だけに出し、画面の外（ステータスバーなど）まで行きすぎても、固定する
    const places = {
      left: { hit: [-Infinity, whole.left + side, whole.top, Infinity], show: [whole.left, whole.top, side, whole.height], mark: [whole.left, whole.top, width('left'), whole.height] },
      right: { hit: [whole.right - side, Infinity, whole.top, Infinity], show: [whole.right - side, whole.top, side, whole.height], mark: [whole.right - width('right'), whole.top, width('right'), whole.height] },
      bottom: { hit: [center.left, center.right, center.bottom - under, Infinity], show: [left, center.bottom - under, right - left, under], mark: [center.left, center.bottom - tall, center.width, tall] },
    };
    const boxOf = ([x, y, w, t]) => ({ left: x, top: y, width: w, height: t });
    return free.map((area) => {
      const { hit, show, mark } = places[area], guide = h(`div.dock-guide.guide-${area}`, {}, h('span', {}, `ここに固定（${AREA_NAMES[area]}）`)), at = boxOf(show);
      for (const key of Object.keys(at)) guide.style[key] = `${at[key]}px`;
      return { area, hit, guide, target: { area, index: this.#state.docks[area].length, mark: boxOf(mark), label: `ここに固定（${AREA_NAMES[area]}）`, guide } };
    });
  }

  /**
   * 画面の位置 → 落ちる所 { area, index か into（重ねる組）と slot（タブの列の上なら、何番目か）, mark（枠の位置）, label }。地図の上なら {}（浮いた窓になる）、いまの場所のままなら null。
   * edges：#openEdges の結果、box：動かしている浮いた窓（画面の端からはみ出させたときも、そちらへ固定する）
   */
  #targetAt(ids, x, y, edges, box) {
    const inside = (rect) => x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom;
    const own = (each) => each.ids.every((id) => ids.includes(id)), partOf = (each) => ids.every((id) => each.ids.includes(id));
    const onto = (area, each, { left, top, width, height }) => ({ area, into: each, mark: { left, top, width, height }, label: '重ねてタブにする' });
    const between = (area, each) => {               // ほかの組のタブの列の上なら、タブとタブの間に入る
      const row = this.#frames.get(each).querySelector('.panel-tabs').getBoundingClientRect(), slot = Math.round((x - row.left) / row.width * each.ids.length);
      return row.height && inside(row) ? { area, into: each, slot, mark: { left: row.left + slot / each.ids.length * row.width - 3, top: row.top, width: 6, height: row.height } } : null;
    };
    for (const each of this.#state.floats.toReversed()) {
      const rect = this.#frames.get(each).getBoundingClientRect();
      if (!own(each) && !partOf(each) && inside(rect)) return between('float', each) ?? onto('float', each, rect);
    }
    for (const [area, node] of Object.entries(this.#areas)) {
      if (node.hidden || !inside(node.getBoundingClientRect())) continue;
      const list = this.#state.docks[area], index = list.findIndex((each) => inside(this.#frames.get(each).getBoundingClientRect())), each = list[index];
      if (!each || own(each)) return null;
      const among = partOf(each) ? null : between(area, each);
      if (among) return among;
      const { left, top, width, height } = this.#frames.get(each).getBoundingClientRect(), across = area === 'bottom', t = across ? (x - left) / width : (y - top) / height;
      const beside = (after) => ({
        area, index: index + after, label: `ここに固定（${AREA_NAMES[area]}・${across ? (after ? '右側' : '左側') : (after ? '下側' : '上側')}）`,
        mark: across ? { left: left + after * width / 2, top, width: width / 2, height } : { left, top: top + after * height / 2, width, height: height / 2 },
      });
      if (t < INSERT) return beside(0);
      if (t > 1 - INSERT) return beside(1);
      return partOf(each) ? null : onto(area, each, { left, top, width, height });
    }
    const near = edges.find(({ hit: [west, east, north, south] }) => x >= west && x <= east && y >= north && y <= south);
    if (near) return near.target;
    const whole = this.main.getBoundingClientRect(), over = box && { left: whole.left - box.x, right: box.x + box.w - whole.right, bottom: box.y + box.h - whole.bottom };
    return edges.find(({ area }) => over?.[area] > OVERHANG)?.target ?? {};
  }
}
