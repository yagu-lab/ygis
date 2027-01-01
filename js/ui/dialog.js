/** 小窓の共通部品 */
import { h } from './dom.js';
import { makeMovable } from './window-frame.js';

/**
 * 小窓を開く（画面の中央に出て、題のドラッグで動かせる）。閉じたとき・Esc は null を返す。look：見た目の種類（'slim' なら、幅の細い小窓）
 * body：中身の部品、または、finish（値を渡すと閉じる関数）を受け取って中身を作る関数。
 * actions = [[ボタンの文字, 返す値を作る関数（undefined を返すと閉じない。ファイルを作るなど、待つ仕事をしてもよい）, 主なボタンか]]
 */
export function openDialog(title, body, actions, look = '') {
  return new Promise((resolve) => {
    let result = null, busy = false;
    const finish = (value) => { result = value; dialog.close(); };
    const heading = h('h2', {}, title), dialog = h('dialog', { 'aria-label': title, className: look }, heading,
      h('div.dialog-body', {}, typeof body === 'function' ? body(finish) : body),
      h('div.dialog-actions', {}, actions.map(([label, value, primary]) => h(primary ? 'button.primary' : 'button', {
        type: 'button', autofocus: !!primary,
        onclick: async () => {
          if (busy) return;                      // 続けて押しても、仕事は1度だけ
          busy = true;
          try {
            const chosen = await value();
            if (chosen !== undefined) finish(chosen);
          } finally {
            busy = false;
          }
        },
      }, label))));
    // 入力欄で Enter を押したら、主なボタンを押したことにする
    dialog.addEventListener('keydown', (ev) => {
      if (ev.key === 'Enter' && !ev.isComposing && ev.target.matches('input')) dialog.querySelector('.primary')?.click();
    });
    dialog.addEventListener('cancel', (ev) => { if (busy) ev.preventDefault(); });      // 仕事の途中では、Esc で閉じない
    dialog.addEventListener('close', () => { dialog.remove(); resolve(result); });
    makeMovable(dialog, heading);
    document.body.append(dialog);
    dialog.showModal();
  });
}

/** 何もせずに閉じるボタン */
export const CANCEL = ['キャンセル', () => null];

export const option = (value, label, selected) => h('option', { value, selected }, label);

export const table = (rows, selector = 'table') => h(selector, {}, rows.map(([name, value]) => h('tr', {}, h('th', {}, name), h('td', {}, value))));

/** 「横並びのボタンから1つ選ぶ」部品。items = [[値, 文字]]。戻り値の sync(値) で、選ばれているものを示す */
export function segmented(label, items, onPick) {
  const buttons = items.map(([value, text]) => h('button', { type: 'button', onclick: () => onPick(value) }, text));
  const node = h('div.segmented', { role: 'group', 'aria-label': label }, buttons);
  return { node, sync: (value) => buttons.forEach((button, i) => button.setAttribute('aria-pressed', String(items[i][0] === value))) };
}
