/**
 * コマンド一覧：メニュー・ツールバー・右クリック・キー操作は、すべてここに登録したコマンドを呼ぶ。
 *  新しい機能は register() で run を渡せば、どこからでも使えるようになる。
 */
import { Emitter } from './emitter.js';

const isMac = /Mac|iPhone|iPad/.test(navigator.platform);

export class Commands extends Emitter {
  place = 'map';                       // いま開いている画面（'map' か 'layout'）。別の画面のコマンドは使えない
  #items = new Map();

  /**
   * spec = { label, icon, hint（説明）, run, enabled（使えるかを返す関数）, checked（オン・オフを返す関数）,
   *   key（例 'Ctrl+O'、'3'）, also（ほかに使えるキーの一覧）, gentle（使えないときは、ブラウザの元の働きに任せるか。文字のコピーなど）, short（ボタンの短い名前）,
   *   place（使える画面。省くと、どちらでも使える） }
   */
  register(id, spec) {
    this.#items.set(id, { id, ...spec });
  }

  get(id) {
    const command = this.#items.get(id);
    if (!command) throw new Error(`未登録のコマンド: ${id}`);
    return command;
  }

  /** ids のコマンドを、画面 place だけで使えるものにする */
  limit(place, ids) { ids.forEach((id) => { this.get(id).place = place; }); }

  isEnabled(id) {
    const { enabled, place = this.place } = this.get(id);
    return place === this.place && (!enabled || enabled());
  }

  run(id) {
    if (this.isEnabled(id)) this.get(id).run();
  }

  /** 使える・使えない、オン・オフの表示を更新するよう知らせる */
  refresh() { this.emit('refresh'); }

  /** マウスを重ねたときの説明 */
  tooltip(id) {
    const { label, hint, key } = this.get(id);
    return [key ? `${label}（${keyLabel(key)}）` : label, hint].filter(Boolean).join('\n');
  }

  /**
   * キー操作を有効にする（文字の入力中と、確認画面を開いている間は反応しない）。
   * first(ev)：先にキーを受け取る処理（使っている道具）。使ったら true を返す
   */
  bindKeys(target, first) {
    target.addEventListener('keydown', (ev) => {
      if (ev.isComposing || ev.altKey || document.querySelector('dialog[open]')) return;
      if (ev.target.closest?.('input:not([type=range]):not([type=checkbox]), select, textarea')) return;
      const ctrl = ev.ctrlKey || ev.metaKey, pressed = `${ctrl ? (ev.shiftKey ? 'Ctrl+Shift+' : 'Ctrl+') : ''}${ev.key}`.toUpperCase();
      const matches = [...this.#items.values()].filter(({ key, also = [] }) => key && [key, ...also].some((k) => k.toUpperCase() === pressed));
      if (first(ev)) { ev.preventDefault(); return; }
      const command = matches.find(({ id }) => this.isEnabled(id));
      if (!command && matches.every(({ gentle }) => gentle)) return;
      ev.preventDefault();
      if (command) this.run(command.id);
    });
  }
}

/** キーの表記（Mac では Ctrl を ⌘ と表示する） */
export const keyLabel = (key) => (isMac ? key.replace('Ctrl+', '⌘').replace('Shift+', '⇧') : key);
