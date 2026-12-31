/** 地図の上の小窓：使っている道具（内容は、道具の card()。js/tools/tools.js）と、谷線（js/app/stream-preview.js）。それと、「編集中」の札 */
import { placeCards } from './card-places.js';
import { segmented, table } from './dialog.js';
import { $, h } from './dom.js';
import { icon } from './icons.js';

/** 列の見出しの付いた表。rows の1行目が、見出し */
const gridOf = ([head, ...rows]) => h('table.info.grid', {}, h('tr', {}, head.map((text) => h('th', {}, text))), rows.map(([name, ...values]) => h('tr', {}, h('th', {}, name), values.map((value) => h('td', {}, value)))));

/** 小窓を1つ作る → 内容を入れる関数（書き方は js/tools/tools.js。null なら隠す）。hint：× の説明、close：× を押したときにすること */
function cardIn(card, hint, close) {
  const title = h('strong'), modes = h('div'), body = h('div.map-card-body'), row = h('div.buttons');
  card.append(h('div.map-card-title', {}, title, h('button.icon-button', { type: 'button', title: hint, onclick: close }, icon('close'))), modes, body, row);
  let shownButtons = '', shownModes = '', chooser = null;

  // 描いている間は何度も呼ばれるので、ボタンは作り直さず、状態だけを変える（押している途中で消えないように）
  return (content) => {
    card.hidden = !content;
    if (!content) return;
    const { rows, grid, note, buttons } = content;
    title.textContent = content.title;
    body.replaceChildren(grid ? gridOf(grid) : '', rows.length ? table(rows, 'table.info.measured') : '', note ? h('p.small', {}, note) : '');
    const labels = buttons.map((button) => button.label).join();
    if (labels !== shownButtons) {
      shownButtons = labels;
      row.replaceChildren(...buttons.map(({ primary }) => h(primary ? 'button.primary' : 'button', { type: 'button' })));
    }
    buttons.forEach(({ label, run, disabled }, i) => Object.assign(row.children[i], { textContent: label, onclick: run, disabled: !!disabled }));
    const names = content.modes?.items.map(([, label]) => label).join() ?? '';
    if (names !== shownModes) {
      shownModes = names;
      chooser = content.modes ? segmented('種類', content.modes.items, content.modes.pick) : null;
      modes.replaceChildren(chooser?.node ?? '');
    }
    chooser?.sync(content.modes.value);
  };
}

export function buildMapCards({ streams, mapTools: { tools } }) {
  const showStreams = cardIn($('streamCard'), '閉じる', () => streams.close()), showTool = cardIn($('toolCard'), '終わる（Esc）', () => tools.use(null));
  const arrange = placeCards($('map'), $('mapCorner'), [$('streamCard'), $('toolCard')]);
  streams.on('change', () => { showStreams(streams.card()); arrange(); });
  tools.on('card', () => { showTool(tools.current.card?.()); arrange(); });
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
