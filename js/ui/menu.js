/**
 * 引き出しメニュー：上部のメニューバーと、右クリックメニューで共通に使う。
 *  メニューの中身は、次のものを並べた一覧（または、それを返す関数）で表す：
 *   null（区切り線）、{ heading: 文字 }（見出し）、{ note: 文字 }（小さな説明）、
 *   { label, icon, key, hint, disabled, checked, run, stay（押しても閉じずに、続けて選べるようにする） }（押すと働く行。checked が true・false なら □☑ の行になる）、
 *   { label, icon, disabled, items }（重ねると、右に開く行。items は中身の一覧か関数）
 */
import { keyLabel } from '../core/commands.js';
import { h } from './dom.js';
import { icon } from './icons.js';

const SLOW_MS = 160;                   // 開いている右のメニューへ、斜めに動かしている間は切り替えない時間

const opened = [];                     // 開いているメニューの要素（後ろほど深い）
let onClosed = null;
let timer = 0;

/** depth より深いメニューを閉じる */
function closeFrom(depth) {
  clearTimeout(timer);
  opened.splice(depth).forEach((el) => { el.owner?.setAttribute('aria-expanded', 'false'); el.remove(); });
}

function closeMenu() {
  if (!opened.length) return;
  const callback = onClosed;
  onClosed = null;
  closeFrom(0);
  callback?.();
}

/** メニューを開く。x, y は左上の位置。はみ出すときは画面の中に収める。onSide(-1 か 1)：左右のキーで隣の見出しへ移るとき */
export function openMenu(items, x, y, { onClose, onSide } = {}) {
  closeMenu();
  onClosed = onClose;
  show(items, 0, onSide, () => [x, y]);
}

/** 1枚分を作って出す。place(要素) → [左, 上] */
function show(items, depth, onSide, place) {
  const rows = () => (typeof items === 'function' ? items() : items).filter((item, i, all) => item || (i > 0 && i < all.length - 1 && all[i - 1]))      // 端や、続いた区切り線は省く
    .map((item) => (!item ? h('hr') : item.heading ? h('div.menu-heading', {}, item.heading) : item.note ? h('div.menu-note', {}, item.note) : row(item, depth)));
  const el = h('div.menu', { role: 'menu', tabIndex: -1 }, rows());
  el.addEventListener('keydown', (ev) => {
    const buttons = [...el.querySelectorAll('button:enabled')], at = buttons.indexOf(document.activeElement), step = { ArrowDown: 1, ArrowUp: -1 }[ev.key];
    if (step) buttons.at((at + step + buttons.length) % buttons.length)?.focus();
    else if (ev.key === 'ArrowRight' && buttons[at]?.openSide) buttons[at].openSide(true);
    else if (ev.key === 'ArrowLeft' && depth) { const { owner } = el; closeFrom(depth); owner.focus(); }
    else if ((ev.key === 'ArrowRight' || ev.key === 'ArrowLeft') && onSide) onSide(ev.key === 'ArrowRight' ? 1 : -1);
    else if (ev.key === 'Escape') closeMenu();
    else return;
    ev.preventDefault();
    ev.stopPropagation();
  });
  el.addEventListener('contextmenu', (ev) => ev.preventDefault());
  ([...document.querySelectorAll('dialog[open]')].at(-1) ?? document.body).append(el);      // 開いている小窓があれば、その上に出す
  const [x, y] = place(el);
  el.style.minWidth = `${el.offsetWidth}px`;                                                // 続けて選ぶ間に、幅が変わらないように
  el.style.left = `${Math.max(4, Math.min(x, innerWidth - el.offsetWidth - 4))}px`;
  el.style.top = `${Math.max(4, Math.min(y, innerHeight - el.offsetHeight - 4))}px`;
  opened.push(el);
  if (!depth) (el.querySelector('button:enabled') ?? el).focus({ preventScroll: true });   // 使える行がなくても、キー操作を受けられるように
  return el;

  function row(item, level) {
    const { label, icon: name, key, hint = '', disabled, checked, run, stay, items: inside } = item;
    const box = typeof checked === 'boolean' && !name;
    const button = h(checked ? 'button.menu-item.checked' : 'button.menu-item', { type: 'button', role: typeof checked === 'boolean' ? 'menuitemcheckbox' : 'menuitem', disabled: !!disabled, title: hint },
      box ? h('span.menu-box', {}, checked ? icon('check') : null) : name ? icon(name) : h('span.icon'),
      h('span.menu-label', {}, label),
      inside ? h('span.menu-more', {}, icon('chevron')) : h('span.menu-key', {}, key ? keyLabel(key) : ''));
    if (typeof checked === 'boolean') button.setAttribute('aria-checked', String(checked));
    if (stay) {
      button.onclick = () => {
        const at = [...el.children].indexOf(button);
        run();
        if (!el.isConnected) return;
        closeFrom(level + 1);
        el.replaceChildren(...rows());
        el.children[at]?.focus({ preventScroll: true });
      };
    } else if (!inside) button.onclick = () => { closeMenu(); run(); };
    else {
      button.setAttribute('aria-haspopup', 'menu');
      button.openSide = (focus = false) => {
        if (opened[level + 1]?.owner !== button) {
          closeFrom(level + 1);
          const { left, right, top } = button.getBoundingClientRect();
          show(inside, level + 1, onSide, (menu) => [right + menu.offsetWidth > innerWidth - 4 ? left - menu.offsetWidth : right, top - 5]).owner = button;
          button.setAttribute('aria-expanded', 'true');
        }
        if (focus) opened[level + 1].querySelector('button:enabled')?.focus();
      };
      button.onclick = () => button.openSide(true);
    }
    button.addEventListener('pointerenter', () => {
      clearTimeout(timer);
      if (!disabled) button.focus({ preventScroll: true });
      const change = () => { if (inside && !disabled) button.openSide(); else if (opened[level + 1]?.owner !== button) closeFrom(level + 1); };
      if (opened[level + 1]) timer = setTimeout(change, SLOW_MS); else change();
    });
    return button;
  }
}

/** コマンド → メニューの1行 */
export function commandItem(commands, id) {
  const { label, icon: name, key, checked } = commands.get(id);
  return { label, icon: name, key, hint: commands.tooltip(id), disabled: !commands.isEnabled(id), checked: checked?.(), run: () => commands.run(id) };
}

/** コマンドの名前の混じった一覧を、メニューの中身にする（中の一覧も） */
export function menuItems(commands, list) {
  return (typeof list === 'function' ? list() : list).map((item) => {
    if (typeof item === 'string') return commandItem(commands, item);
    return item?.items ? { ...item, items: () => menuItems(commands, item.items) } : item;
  });
}

/** 要素を右クリックしたときのメニュー。items(出来事) → メニューの中身（null なら開かない） */
export function onContextMenu(node, items) {
  node.addEventListener('contextmenu', (ev) => {
    const list = items(ev);
    if (!list) return;
    ev.preventDefault();
    ev.stopPropagation();
    openMenu(list, ev.clientX, ev.clientY);
  });
}

/** 押すとメニューの開くボタンにする（開いているときに押すと閉じる）。items() → メニューの中身 */
export function opensMenu(button, items, options = {}) {
  button.setAttribute('aria-haspopup', 'menu');
  button.setAttribute('aria-expanded', 'false');
  const isOpen = () => button.getAttribute('aria-expanded') === 'true';
  button.openMenu = () => {
    const box = button.getBoundingClientRect();
    openMenu(items, box.left, box.bottom, { ...options, onClose: () => button.setAttribute('aria-expanded', 'false') });
    button.setAttribute('aria-expanded', 'true');
  };
  button.addEventListener('pointerdown', (ev) => {
    if (ev.button) return;
    ev.stopPropagation();
    ev.preventDefault();
    if (isOpen()) closeMenu(); else if (!button.disabled) button.openMenu();
  });
  button.addEventListener('keydown', (ev) => {
    if (!['Enter', ' ', 'ArrowDown'].includes(ev.key)) return;
    ev.preventDefault();
    button.openMenu();
  });
  return button;
}

/** メニューバーを作る。menus = [[見出し, 中身の一覧（menuItems）]…] */
export function buildMenuBar(host, commands, menus) {
  const buttons = menus.map(([label, list], index) => {
    const button = h('button.menubar-item', { type: 'button' }, label);
    opensMenu(button, () => menuItems(commands, list), { onSide: (step) => buttons.at((index + step) % buttons.length).openMenu() });
    // どれかのメニューが開いている間は、隣の見出しに重ねるだけで切り替わる
    button.addEventListener('pointerenter', () => {
      if (buttons.some((other) => other !== button && other.getAttribute('aria-expanded') === 'true')) button.openMenu();
    });
    return button;
  });
  host.append(...buttons);
}

// メニューの外を押したら閉じる（開いたボタン自身を押したときは、opensMenu が閉じる）
document.addEventListener('pointerdown', (ev) => { if (!opened.some((el) => el.contains(ev.target)) && !ev.target.closest?.('[aria-haspopup=menu][aria-expanded=true]')) closeMenu(); }, true);
window.addEventListener('blur', closeMenu);
window.addEventListener('resize', closeMenu);
