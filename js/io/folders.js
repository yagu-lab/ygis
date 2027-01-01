/**
 * フォルダへの参照：ブラウザパネルの「お気に入り」（ブラウザに覚えておく）と、今回の起動の間に選ばれたフォルダ。
 *  中にあるファイルが1つ渡されたとき、同じフォルダの仲間（.dbf・.shx・.prj・.tfw）を自動でそろえるのにも使う。
 *  知らせる出来事：'change'（お気に入りの増減）
 */
import { Emitter } from '../core/emitter.js';
import { getSetting, setSetting } from '../core/settings.js';
import { dropHandle, findHandle, keepHandle } from './handle-store.js';
import { companionsIn, isLonely, isStyle } from './open-files.js';
import { unlessCancelled } from './save-file.js';

const KEY = 'favorites';

class Folders extends Emitter {
  list = [];                             // お気に入り [{ key, name, handle, locked（読み取りの許可を、まだもらっていないか）, missing（見つからないか） }]
  #visited = [];                         // 今回の起動の間に選ばれたフォルダ
  #loaded = null;                        // お気に入りを思い出す仕事

  /** 前に登録したお気に入りを思い出す（何度呼んでも、1度だけ） */
  load() { return (this.#loaded ??= this.#recall()); }

  async #recall() {
    const saved = await Promise.all(getSetting(KEY, []).map(async (item) => ({ ...item, handle: await findHandle(item.key) })));
    this.list = saved.filter(({ handle }) => handle);
    await Promise.all(this.list.map(async (item) => { item.locked = !await this.#isOpen(item.handle); }));
    this.emit('change');
    this.check();
  }

  /** お気に入りのフォルダが、いまも見つかるかを確かめて、印（missing）を付け直す（許可をもらっていないものは、開くまで分からない） */
  async check() {
    await Promise.all(this.list.filter(({ locked }) => !locked).map(async ({ handle }) => this.mark(handle, !await handle.values().next().then(() => true, () => false))));
  }

  /** 開けた・開けなかったフォルダに、印を付ける */
  mark(handle, missing) {
    const item = this.list.find((each) => each.handle === handle);
    if (!item || !!item.missing === missing) return;
    item.missing = missing;
    this.emit('change');
  }

  get canPick() { return !!window.showDirectoryPicker; }

  async #isOpen(handle) { return await handle.queryPermission({ mode: 'read' }) === 'granted'; }

  /** 登録したフォルダの中を読む許可を求める → もらえたか。asked：確認の画面を出してよいか（人が押した直後だけ出せる） */
  async unlock(handle, asked = true) {
    const open = await this.#isOpen(handle) || (asked && await handle.requestPermission({ mode: 'read' }) === 'granted'), item = this.list.find((each) => each.handle === handle);
    if (item && item.locked === open) {
      item.locked = !open;
      this.emit('change');
    }
    return open;
  }

  /** フォルダを選んでもらう（取り消したときは null）。near：最初に開く場所（ファイルの参照なら、その入っているフォルダ。'desktop' など。省くと、前に選んだ所） */
  pick(near = '') { return window.showDirectoryPicker(near ? { startIn: near } : { id: 'ygis-folder' }).catch(unlessCancelled); }

  /** お気に入りに加える → 加えた項目（すでにあれば、それ。選ばれたことで、読めるようになっている） */
  async add(handle) {
    for (const item of this.list) {
      if (!await item.handle.isSameEntry(handle)) continue;
      await this.unlock(item.handle, false);
      return item;
    }
    const item = { key: `folder:${crypto.randomUUID()}`, name: handle.name, handle, locked: false };
    await keepHandle(item.key, handle);
    this.list = [...this.list, item];
    this.#commit();
    return item;
  }

  remove(item) {
    this.list = this.list.filter((other) => other !== item);
    dropHandle(item.key);
    this.#commit();
  }

  #commit() {
    setSetting(KEY, this.list.map(({ key, name }) => ({ key, name })));
    this.emit('change');
  }

  /** 書き出しや修復で選ばれたフォルダを、今回の起動の間だけ覚えておく */
  visit(handle) { if (!this.#visited.includes(handle)) this.#visited.push(handle); }

  /** ファイルの入っているフォルダを、知っているフォルダの中から探す。下の階層は、いくら深くてもよい → { root（お気に入りなど。いくつもあれば、読み取りの許可があるもの）, path: [フォルダ名…, ファイル名], isOpen（許可があるか） }（なければ null） */
  async locate(file) {
    await this.load();
    let closed = null;
    for (const root of [...this.list.map((item) => item.handle), ...this.#visited]) {
      const path = await root.resolve(file).catch(() => null);
      if (path && await this.#isOpen(root)) return { root, path, isOpen: true };
      if (path) closed ??= { root, path, isOpen: false };
    }
    return closed;
  }

  /** folder の中（下の階層も）にあるファイルの参照だけを選ぶ */
  async inside(folder, handles) {
    const paths = await Promise.all(handles.map((handle) => folder.resolve(handle).catch(() => null)));
    return handles.filter((_, i) => paths[i]);
  }

  /** ファイルの参照を、入っているお気に入りのフォルダにまとめる → { roots：フォルダ（なるべく少ない数で）, loose：どのフォルダにも入っていない参照 } */
  async cover(handles) {
    await this.load();
    const places = await Promise.all(this.list.map(async ({ handle }) => ({ handle, files: await this.inside(handle, handles) }))), roots = [];
    for (let loose = handles; ;) {
      const [best] = places.map(({ handle, files }) => ({ handle, files: files.filter((file) => loose.includes(file)) })).sort((a, b) => b.files.length - a.files.length);
      if (!best?.files.length) return { roots, loose };
      roots.push(best.handle);
      loose = loose.filter((file) => !best.files.includes(file));
    }
  }

  /** locate の結果 → ファイルの入っているフォルダ（読み取りの許可がいる） */
  async parentIn({ root, path }) {
    let folder = root;
    for (const name of path.slice(0, -1)) folder = await folder.getDirectoryHandle(name);
    return folder;
  }

  /** 覚えていたファイルの参照 → 読める参照。許可がなければ、許可のあるフォルダからたどり直す（フォルダを許可しても、その前に取り出してあった参照は、許可のないままになる）。どちらもなければ、もとのまま */
  async reach(handle) {
    const place = await this.#isOpen(handle) ? null : await this.locate(handle);
    return place?.isOpen ? (await this.parentIn(place)).getFileHandle(place.path.at(-1)) : handle;
  }

  /** locate の結果と同じフォルダにある、name と同じ名前の付属ファイル（フォルダを開けなければ、なし） */
  #companions(place, name) { return this.parentIn(place).then((folder) => companionsIn(folder, name)).catch(() => []); }

  /** ファイルの参照 handle と同じフォルダ（登録済みで、読む許可のあるもの）にある、name と同じ名前のスタイルファイル → { yml, qml }（ないものは、なし） */
  async stylesBeside(handle, name) {
    const place = await this.locate(handle);
    if (!place?.isOpen) return {};
    const friends = await this.#companions(place, name);
    return Object.fromEntries(friends.filter(({ file }) => isStyle(file.name)).map(({ file }) => [file.name.slice(-3).toLowerCase(), file]));
  }

  /**
   * 渡されたファイルに足りない仲間を、同じフォルダからそろえる。
   * → { entries（仲間を加えたもの）, known：フォルダの中を確かめられたファイル（File の集まり）, waiting：入っているフォルダは分かるが、まだ読み取りの許可がないもの（File → フォルダの参照） }
   */
  async complete(entries) {
    const added = [], known = new Set(), waiting = new Map();
    for (const { handle, file } of entries.filter((entry) => entry.handle && isLonely(entry, entries))) {
      const found = await this.locate(handle);
      if (!found) continue;
      if (!found.isOpen) { waiting.set(file, found.root); continue; }
      const friends = await this.#companions(found, file.name);
      known.add(file);
      added.push(...friends.filter((friend) => !entries.some((entry) => entry.file.name === friend.file.name)));
    }
    return { entries: [...entries, ...added], known, waiting };
  }
}

export const folders = new Folders();
