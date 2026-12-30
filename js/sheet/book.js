/**
 * 印刷レイアウトの束：1つのプロジェクトに、レイアウトを MOST まで作れる。用紙・パーツ・元に戻すための記録は、レイアウトごとに別。画面には関わらない。
 *  sheet は、いつも、開いているレイアウト（current）を指す。ほかのレイアウトは、page（sheet.js の「ページ」）のまま、しまってある。
 *  知らせる出来事：'leave'（別のレイアウトに替わる前）、'change'（名前・数・開いているものが変わった）、'edited'（保存が必要な変更があった）
 */
import { Emitter } from '../core/emitter.js';
import { blankPage, copyOf, forgetPlaces, isUsed, savedPage, Sheet } from './sheet.js';

export const MOST = 5;
export const LONGEST = 40;             // 名前の長さ（文字の数）の上限
const FIRST_NAME = 'レイアウト1';
const IS_PLAIN = /^レイアウト\d+( \(\d+\))?$/;       // 自動で付けた名前

export class Book extends Emitter {
  sheet = new Sheet();
  list = [];                           // [{ id, name, page }]（タブの並ぶ順）
  current = null;
  #lastId = 0;

  constructor() {
    super();
    this.sheet.on('edited', () => this.emit('edited'));
    this.restore([]);
  }

  get isFull() { return this.list.length >= MOST; }
  /** 開いているレイアウトに、使う人が付けた名前（付けていなければ、空） */
  get title() { return IS_PLAIN.test(this.current.name) ? '' : this.current.name; }

  find(id) { return this.list.find((each) => each.id === id); }

  /** ほかと重ならない名前。同じ名前があれば、後ろに (2)、(3)… を付ける。taken：もうある名前 */
  #unique(name, taken = this.list.map((each) => each.name)) {
    const wanted = name.trim().slice(0, LONGEST), stem = wanted.replace(/ \(\d+\)$/, '');
    let free = wanted;
    for (let n = 2; taken.includes(free); n++) free = `${stem} (${n})`;
    return free;
  }

  // ---- プロジェクトを替える・保存する ----

  /** 記録（encode の結果の一覧。なければ空）から戻す。空なら、白紙のレイアウトを1つだけ作る */
  restore(saved) {
    this.list = [];
    for (const [i, each] of (saved.length ? saved.slice(0, MOST) : [null]).entries()) {
      const name = typeof each?.name === 'string' && each.name.trim() ? each.name : `レイアウト${i + 1}`;
      this.list.push({ id: ++this.#lastId, name: this.#unique(name), page: savedPage(each) });
    }
    this.#turn(this.list[0]);
    this.emit('change');
  }

  /** .ygis に入れる記録。一度も使っていなければ undefined */
  encode() {
    const [{ name, page }, ...others] = this.list;
    return others.length || name !== FIRST_NAME || isUsed(page) ? this.list.map((each) => ({ name: each.name, ...each.page.state })) : undefined;
  }

  /** 地図の座標系が変わって、マップフレームの場所が使えなくなったとき */
  forgetPlaces() {
    this.list.forEach(({ page }) => forgetPlaces(page));
    this.sheet.emit('change');
  }

  // ---- 開く・増やす・名前を変える・消す ----

  #turn(next) {
    if (this.current) this.emit('leave');
    this.current = next;
    this.sheet.open(next.page);
  }

  open(id) {
    const next = this.find(id);
    if (!next || next === this.current) return;
    this.#turn(next);
    this.emit('change');
  }

  /** 新しいレイアウトを、at 番目に入れて、開く */
  #insert(name, page, at) {
    if (this.isFull) return;
    const made = { id: ++this.#lastId, name: this.#unique(name), page };
    this.list.splice(at, 0, made);
    this.#turn(made);
    this.emit('change');
    this.emit('edited');
  }

  /** 白紙のレイアウトを加える */
  add() {
    let n = this.list.length + 1;
    while (this.list.some(({ name }) => name === `レイアウト${n}`)) n++;
    this.#insert(`レイアウト${n}`, blankPage(), this.list.length);
  }

  /** 同じ中身のレイアウトを、すぐ右に加える */
  duplicate(id) {
    const { name, page } = this.find(id);
    this.#insert(name, copyOf(page), this.list.findIndex((each) => each.id === id) + 1);
  }

  /** 名前を変える（空なら、変えない） */
  rename(id, name) {
    const made = this.find(id);
    if (!made || !name.trim() || name.trim() === made.name) return;
    made.name = this.#unique(name, this.list.filter((each) => each !== made).map((each) => each.name));
    this.emit('change');
    this.emit('edited');
  }

  /** 消す（最後の1つは消せない）。開いているものを消したら、隣を開く */
  remove(id) {
    const at = this.list.findIndex((each) => each.id === id);
    if (at < 0 || this.list.length < 2) return;
    const [gone] = this.list.splice(at, 1);
    if (gone === this.current) this.#turn(this.list[Math.min(at, this.list.length - 1)]);
    this.emit('change');
    this.emit('edited');
  }
}
