/**
 * 地図の上の、画面のタブ：「マップ」、レイアウト（1つに1枚）、レイアウトを増やす ＋。
 *  レイアウトのタブは、ダブルクリック（か F2）で名前を変える、⧉ で複製する（開いているタブに出る）、× で消す。右クリックのメニューからも、同じことができる。
 */
import { LONGEST, MOST } from '../sheet/book.js';
import { confirmRemoveLayout } from './dialogs.js';
import { h } from './dom.js';
import { icon } from './icons.js';
import { onContextMenu } from './menu.js';

const FULL = `レイアウトは、1つのプロジェクトに ${MOST} つまでです`;

/** paper：レイアウトの画面（LayoutView）、book：レイアウトの束 → { rename(番号)：タブの上で名前を直し始める、remove(番号)：確かめてから消す } */
export function buildPlaceTabs(host, { paper, book }) {
  const mapTab = tabOf('mapTab', 'マップ', () => paper.hide()), pages = h('div.page-tabs', { role: 'presentation' });
  const plus = h('button.tab-add', { type: 'button', 'aria-label': '新規印刷レイアウト', onclick: () => { book.add(); paper.show(); } }, icon('plus'));
  const made = new Map();                // レイアウトの番号 → { frame, tab, label, close, copy }
  let listed = '';
  mapTab.tab.title = '2D・3D の地図';
  host.append(mapTab.frame, pages, plus);

  /** タブの1つ：枠の中に、画面を替えるボタンと、小さなボタン（tools）を並べる。name：印の名前（レイアウトは、名前を長く見せるために、印を付けない） */
  function tabOf(name, text, onclick, ...tools) {
    const label = h('span.tab-name', {}, text), tab = h('button.place-tab', { type: 'button', role: 'tab', onclick }, name && icon(name), label);
    return { frame: h('div.tab-frame', { role: 'presentation' }, tab, tools), tab, label };
  }
  const tool = (name, label, onclick) => h('button.tab-tool', { type: 'button', 'aria-label': label, onclick }, icon(name));

  function addTab(id) {
    const copy = tool('duplicate', 'このレイアウトを複製', () => book.duplicate(id)), close = tool('close', 'このレイアウトを削除', () => remove(id)), page = tabOf(null, '', () => paper.show(id), copy, close);
    Object.assign(page.tab, { ondblclick: () => rename(id), onkeydown: (ev) => { if (ev.key === 'F2') rename(id); } });
    onContextMenu(page.frame, () => [
      { label: '名前を変更', icon: 'rename', key: 'F2', run: () => rename(id) },
      { label: '複製', icon: 'duplicate', hint: book.isFull ? FULL : '', disabled: book.isFull, run: () => { book.duplicate(id); paper.show(); } }, null,
      { label: '削除', icon: 'trash', disabled: book.list.length < 2, run: () => remove(id) },
    ]);
    made.set(id, { ...page, copy, close });
  }

  /** タブの上で、名前を直す（Enter か、ほかの所を押すと決まる。Esc でやめる） */
  function rename(id) {
    const { frame, tab } = made.get(id), input = h('input.tab-editor', { type: 'text', value: book.find(id).name, maxLength: LONGEST, 'aria-label': 'レイアウトの名前', autocomplete: 'off', spellcheck: false });
    let isDone = false;
    const finish = (keeps) => {
      if (isDone) return;
      isDone = true;
      input.remove();
      tab.hidden = false;
      if (keeps) book.rename(id, input.value);
    };
    input.onblur = () => finish(true);
    input.onkeydown = (ev) => {
      if (ev.isComposing || !['Enter', 'Escape'].includes(ev.key)) return;
      ev.preventDefault();
      finish(ev.key === 'Enter');
    };
    tab.hidden = true;
    frame.prepend(input);
    input.focus();
    input.select();
  }

  async function remove(id) {
    const { name, page: { state: { parts } } } = book.find(id);
    if (!parts.length || await confirmRemoveLayout(name, parts.length)) book.remove(id);
  }

  const show = () => {
    const { list, current, isFull } = book, now = JSON.stringify(list.map(({ id }) => id));
    if (now !== listed) {
      listed = now;
      for (const id of made.keys()) if (!book.find(id)) made.delete(id);
      list.forEach(({ id }) => { if (!made.has(id)) addTab(id); });
      pages.replaceChildren(...list.map(({ id }) => made.get(id).frame));
    }
    const mark = ({ frame, tab }, isOn) => { frame.classList.toggle('on', isOn); tab.setAttribute('aria-selected', String(isOn)); };
    mark(mapTab, !paper.isOpen);
    for (const { id, name } of list) {
      const page = made.get(id), { frame, tab, label, copy, close } = page, isOn = paper.isOpen && id === current.id;
      mark(page, isOn);
      label.textContent = name;
      tab.title = `${name}（ダブルクリックで名前を変更）`;
      copy.hidden = !isOn;
      copy.disabled = isFull;
      copy.title = isFull ? FULL : 'このレイアウトを複製';
      close.disabled = list.length < 2;
      close.title = list.length < 2 ? '最後の1つは消せません' : 'このレイアウトを削除';
      if (isOn) frame.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    }
    plus.disabled = isFull;
    plus.title = isFull ? FULL : `新規印刷レイアウト（あと ${MOST - list.length} つ）`;
  };
  paper.on('place', show);
  book.on('change', show);
  show();
  return { rename, remove };
}
