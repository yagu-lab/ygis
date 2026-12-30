/** 道具の小窓（地図の右上）と、その上に出る「編集中」の札。小窓の中身は、使っている道具の card() で決まる（js/tools/tools.js） */
import { segmented, table } from './dialog.js';
import { $, h } from './dom.js';
import { icon } from './icons.js';

export function buildToolCard(tools) {
  const title = h('strong'), modes = h('div'), body = h('div.tool-card-body'), row = h('div.buttons');
  const close = h('button.icon-button', { type: 'button', title: '終わる（Esc）', onclick: () => tools.use(null) }, icon('close'));
  const card = $('toolCard');
  card.append(h('div.tool-card-title', {}, title, close), modes, body, row);
  let shownButtons = '', shownModes = '', chooser = null;

  // 描いている間は何度も呼ばれるので、ボタンは作り直さず、状態だけを変える（押している途中で消えないように）
  tools.on('card', () => {
    const content = tools.current.card?.();
    card.hidden = !content;
    if (!content) return;
    title.textContent = content.title;
    body.replaceChildren(content.rows.length ? table(content.rows, 'table.info.measured') : '', content.note ? h('p.small', {}, content.note) : '');
    const labels = content.buttons.map((button) => button.label).join();
    if (labels !== shownButtons) {
      shownButtons = labels;
      row.replaceChildren(...content.buttons.map(({ primary }) => h(primary ? 'button.primary' : 'button', { type: 'button' })));
    }
    content.buttons.forEach(({ label, run, disabled }, i) => Object.assign(row.children[i], { textContent: label, onclick: run, disabled: !!disabled }));
    const names = content.modes?.items.map(([, label]) => label).join() ?? '';
    if (names !== shownModes) {
      shownModes = names;
      chooser = content.modes ? segmented('種類', content.modes.items, content.modes.pick) : null;
      modes.replaceChildren(chooser?.node ?? '');
    }
    chooser?.sync(content.modes.value);
  });
}

/** どのレイヤを編集しているかの札（保存していない変更があれば ＊ を付ける） */
export function buildEditingMark(editor) {
  const mark = $('editingMark');
  editor.on('change', () => {
    const { layer, dirty } = editor;
    mark.hidden = !layer;
    if (layer) mark.replaceChildren(icon('edit'), h('span', {}, '編集中：', h('strong', {}, layer.name), dirty ? '＊' : ''));
    mark.title = dirty ? '保存していない変更があります。「レイヤ保存」で、シェイプファイルに書き込みます' : '';
  });
}
