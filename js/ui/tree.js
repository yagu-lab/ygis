/**
 * 木の形の一覧（ブラウザパネルと、プロセッシングツールボックスで共通に使う）。
 *  枝や葉 = { key（ほかと重ならない名前）, label, icon（名前か、あとで決まるなら Promise）, title（重ねたときの説明）, note（右に薄く出す文字）, words（検索で見つけるための、ほかの呼び名）,
 *    children：中身の一覧、または、開いたときに呼ぶ関数（一覧か Promise を返す。null なら、まだ開けない）、
 *    run()（ダブルクリック・Enter）, menu() → 右クリックのメニュー, drag(選んでいる葉の一覧) → 落とされたときの処理（drag-source.js）, disabled }
 *  children のあるものは枝。クリックで選び、Shift・Ctrl（⌘）でいくつも選べる。
 */
import { h } from './dom.js';
import { dragSource } from './drag-source.js';
import { icon } from './icons.js';
import { onContextMenu } from './menu.js';

const SLOW = 300;                      // 枝の中身を読むのに、これより長くかかったら「読み込み中」と出す（ミリ秒）

export class Tree {
  #roots = [];
  #loaded = new Map();                 // 枝の名前 → 読み終えた中身（関数で作るもの）
  #loading = new Map();                // 読んでいる途中の枝の名前 → その Promise
  #slow = new Set();                   // 読むのに時間のかかっている枝（「読み込み中」と出す）
  #shown = [];                         // いま見えている行 [{ item, row, parent }]
  #anchor = null;                      // Shift でまとめて選ぶときの、始まり
  #turn = 0;                           // 描き直しの回数（遅れて届いた、古い中身を捨てるため）
  selected = new Set();                // 選んでいるものの名前
  word = '';                           // 絞り込みの文字

  /** label：読み上げ用の名前、opened：初めから開いておく枝の名前、onOpen(開いている枝の一覧)：開閉したとき、onSelect()：選び直したとき */
  constructor(label, { opened = [], onOpen, onSelect } = {}) {
    Object.assign(this, { onOpen, onSelect });
    this.opened = new Set(opened);
    this.node = h('ul.tree', { role: 'tree', 'aria-label': label, tabIndex: 0, onkeydown: (ev) => this.#key(ev) });
  }

  /** 中身を入れ替える */
  show(roots) {
    this.#roots = roots;
    return this.#draw();
  }

  /** key（と、その中）の読み終えた中身を捨てて、読み直す。省くと全部 */
  refresh(key = '') {
    for (const each of this.#loaded.keys()) if (each.startsWith(key)) this.#loaded.delete(each);
    return this.#draw();
  }

  search(word) {
    this.word = word.normalize('NFKC').trim().toLowerCase();
    return this.#draw();
  }

  /** すべての枝を開く・閉じる（まだ中身を読んでいないものは、開かない） */
  openAll(open) {
    const each = (item) => { const inside = this.#insideOf(item); if (!inside) return; this.opened.add(item.key); inside.forEach(each); };
    if (open) this.#roots.forEach(each); else this.opened.clear();
    this.#changed();
  }

  /** 選んでいる葉・枝 */
  get chosen() { return this.#shown.filter(({ item }) => this.selected.has(item.key)).map(({ item }) => item); }

  #insideOf({ key, children }) {
    if (typeof children !== 'function') return children;
    return this.#loaded.get(key) ?? (this.#slow.has(key) ? [{ key: `${key}/…`, label: '読み込み中…', icon: 'blank', disabled: true }] : undefined);
  }

  #changed() {
    this.onOpen?.([...this.opened]);
    return this.#draw();
  }

  /** 枝を開く・閉じる */
  async toggle(item, open = !this.opened.has(item.key)) {
    if (!item.children) return;
    if (open) {
      this.opened.add(item.key);
      if (typeof item.children === 'function' && !this.#loaded.get(item.key)) await this.#load(item, true);
    } else this.opened.delete(item.key);
    await this.#changed();
  }

  /** 枝の中身を読む。asked：人が開いたときか（ブラウザの許可の画面を出してよいか）。開けなければ、閉じておく */
  #load(item, asked) {
    const { key } = item, timer = setTimeout(() => { this.#slow.add(key); this.#draw(); }, SLOW);
    const job = (async () => {
      const inside = await item.children(asked);
      clearTimeout(timer);
      const slow = this.#slow.delete(key);
      if (this.#loading.get(key) !== job) return;            // 待っている間に、読み直しが始まった
      this.#loading.delete(key);
      if (inside) this.#loaded.set(key, inside); else this.opened.delete(key);
      if (slow) this.#draw();
    })();
    this.#loading.set(key, job);
    return job;
  }

  #matches({ label, words = '' }) { return `${label} ${words}`.normalize('NFKC').toLowerCase().includes(this.word); }

  async #draw() {
    const turn = ++this.#turn;
    // 前に開いていた枝の中身を、上の階層から順に読む
    const prepare = async (items) => Promise.all(items.map(async (item) => {
      if (!item.children || !this.opened.has(item.key)) return;
      if (typeof item.children === 'function' && !this.#loaded.has(item.key)) {
        if (this.#slow.has(item.key)) return;                // 「読み込み中」と出しておく（読み終えたら、描き直す）
        await (this.#loading.get(item.key) ?? this.#load(item, false));
      }
      await prepare(this.#insideOf(item) ?? []);
    }));
    await prepare(this.#roots);
    if (turn !== this.#turn) return;
    const { scrollTop } = this.node, focused = document.activeElement === this.node;
    this.#shown = [];
    this.node.replaceChildren(...this.#roots.map((item) => this.#branch(item, 0, null, false)).filter(Boolean));
    this.node.scrollTop = scrollTop;
    if (focused) this.node.focus({ preventScroll: true });
  }

  /** 絞り込みに合うか、合うものを中に持つ枝だけを作る。kept：親が絞り込みに合っているか */
  #branch(item, depth, parent, kept) {
    const inside = this.#insideOf(item), isBranch = !!item.children, match = !this.word || kept || this.#matches(item);
    const open = isBranch && (this.word ? !!inside : this.opened.has(item.key)), at = this.#shown.length;
    const row = h('div.tree-row', { title: item.title ?? item.label, style: `padding-left:${6 + depth * 16}px` },
      isBranch ? h('button.twisty', { type: 'button', tabIndex: -1, title: '開く・閉じる', onclick: () => this.toggle(item) }, icon('chevron')) : h('span.twisty'),
      this.#iconOf(item), h('span.layer-name', {}, item.label), item.note ? h('span.tree-note', {}, item.note) : null);
    this.#shown.push({ item, row, parent });
    const nodes = open ? (inside ?? []).map((child) => this.#branch(child, depth + 1, item, match && !!this.word)).filter(Boolean) : [];
    if (!match && !nodes.length) { this.#shown.splice(at); return null; }
    row.classList.toggle('disabled', !!item.disabled);
    this.#mark(row, item);
    row.addEventListener('click', (ev) => { if (!ev.target.closest('button')) this.#pick(item, ev); });
    row.addEventListener('dblclick', (ev) => { if (!ev.target.closest('button')) this.#run(item); });
    if (item.menu) onContextMenu(row, () => { if (!this.selected.has(item.key)) this.#pick(item, {}); return item.menu(); });
    if (item.drag) dragSource(row, () => { if (!this.selected.has(item.key)) this.#pick(item, {}); return item.drag(this.chosen.filter((other) => other.drag)); });
    const node = h('li', { role: 'treeitem' }, row, isBranch && open ? h('ul', { role: 'group' }, nodes) : null);
    node.dataset.key = item.key;
    if (isBranch) { node.setAttribute('aria-expanded', String(open)); node.classList.toggle('collapsed', !open); }
    return node;
  }

  #iconOf({ icon: name }) {
    if (typeof name === 'string') return icon(name);
    const place = h('span.icon');
    name.then((found) => place.replaceWith(icon(found)));
    return place;
  }

  #mark(row, item) {
    const on = this.selected.has(item.key);
    row.classList.toggle('selected', on);
    row.setAttribute('aria-selected', String(on));
  }

  #run(item) {
    if (item.disabled) return;
    if (item.run) item.run(); else this.toggle(item);
  }

  #pick(item, { shiftKey, ctrlKey, metaKey }) {
    const { key } = item, keys = this.#shown.map((each) => each.item.key);
    if (shiftKey && keys.includes(this.#anchor)) {
      const [from, to] = [keys.indexOf(this.#anchor), keys.indexOf(key)].sort((a, b) => a - b);
      this.selected = new Set(keys.slice(from, to + 1));
    } else {
      this.#anchor = key;
      if (ctrlKey || metaKey) { if (!this.selected.delete(key)) this.selected.add(key); } else this.selected = new Set([key]);
    }
    this.#shown.forEach((each) => this.#mark(each.row, each.item));
    this.onSelect?.();
  }

  #key(ev) {
    const at = this.#shown.findIndex(({ item }) => item.key === [...this.selected].at(-1)), now = this.#shown[at], step = { ArrowDown: 1, ArrowUp: -1 }[ev.key];
    const go = (next) => { if (!next) return; this.#pick(next.item, {}); next.row.scrollIntoView({ block: 'nearest' }); };
    if (step) go(this.#shown[Math.max(0, Math.min(this.#shown.length - 1, at + step))]);
    else if (!now) return;
    else if (ev.key === 'Enter') this.#run(now.item);
    else if (ev.key === 'ArrowRight') this.toggle(now.item, true);
    else if (ev.key === 'ArrowLeft') { if (now.item.children && this.opened.has(now.item.key)) this.toggle(now.item, false); else go(this.#shown.find(({ item }) => item === now.parent)); } else return;
    ev.preventDefault();
    ev.stopPropagation();
  }
}
