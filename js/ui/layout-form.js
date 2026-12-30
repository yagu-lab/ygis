/** 「プロパティ」パネルの「パーツ」：印刷レイアウトで選んでいるパーツの設定。何も選んでいなければ、用紙の設定。{ nodes, sync（表示を今の設定にそろえる関数） } を返す */
import { short } from '../core/format.js';
import { LONGEST } from '../sheet/book.js';
import { BAR_LOOKS, creditText, NORTH_DESIGNS, northMark } from '../sheet/draw.js';
import { layersFor, rowOf } from '../sheet/legend.js';
import { COUNTS, FONT_SIZES, HALOS, MARGINS, PADS, THICKNESSES } from '../sheet/sheet.js';
import { canvasOf } from '../sheet/svg.js';
import { colorField } from './color-field.js';
import { option, segmented } from './dialog.js';
import { h } from './dom.js';
import { button, percent, runAll, slider } from './form-parts.js';
import { info } from './info.js';
import { scaleField } from './scale-field.js';
import { sortList } from './sort-list.js';

const ALIGNS = [['left', '左'], ['center', '中央'], ['right', '右']], COLUMNS = [[1, '1列'], [2, '2列'], [3, '3列']];
const MARK_BOX = [30, 36];             // 方位記号の見本の大きさ
const NORTH_SIZES = [5, 100];          // 方位記号の高さの範囲 mm

/** paper：レイアウトの画面（LayoutView） */
export function layoutForm(paper, project) {
  const { selected: part } = paper.sheet;
  return part ? partForm(paper, project, part) : sheetForm(paper);
}

function partForm(paper, project, part) {
  const { sheet } = paper, updates = [], set = (changes, key = null) => sheet.change(part, changes, key);

  // ---- 設定の1行ずつ ----

  const check = (key, label) => {
    const input = h('input', { type: 'checkbox', onchange: () => set({ [key]: input.checked }) });
    updates.push(() => { input.checked = part[key]; });
    return h('label.check', {}, input, label);
  };
  const choice = (key, label, items) => {
    const { node, sync } = segmented(label, items, (value) => set({ [key]: value }));
    updates.push(() => sync(part[key]));
    return h('div.named-select', {}, label, node);
  };
  const color = (key, label) => {
    const field = colorField(label, (picked) => set({ [key]: picked }, key));
    updates.push(() => field.show(part[key]));
    return h('div.color-field', {}, label, field.node);
  };
  /** 数を入れる欄。read・write：値を、設定から読む・設定に書く方法（省くと、key の値そのもの） */
  const amount = (key, label, [min, max], step, unit, read = () => part[key], write = (value) => ({ [key]: value })) => {
    const isGood = (value) => value >= min && value <= max && (step < 1 || Number.isInteger(value)), show = () => { input.value = short(+read().toFixed(2)); };
    const input = h('input', { type: 'number', min, max, step, 'aria-label': label, oninput: () => { if (isGood(input.valueAsNumber)) set(write(input.valueAsNumber), key); }, onblur: () => show() });
    updates.push(() => { if (document.activeElement !== input) show(); });
    return h('label.named-select.size-row', {}, label, h('span', {}, input, unit && ` ${unit}`));
  };
  /** 文字の欄。打つたびに、用紙に出る */
  const words = (key, label, hint, tag = 'textarea') => {
    const input = h(tag, { placeholder: hint, spellcheck: false, autocomplete: 'off', oninput: () => set({ [key]: input.value }, key) });
    if (tag === 'input') input.type = 'text'; else input.rows = 3;
    updates.push(() => { if (input.value !== part[key]) input.value = part[key]; });
    return h('label.field', {}, label, input);
  };
  const fontSize = () => amount('size', '文字の大きさ', FONT_SIZES, 0.5, 'pt');
  /** 凡例と縮尺記号が合わせるマップフレーム。2つ以上あるときだけ出す */
  const target = () => {
    const { maps } = sheet, select = h('select', { onchange: () => set({ target: +select.value }) }, maps.map((map) => option(map.id, sheet.nameOf(map), map === sheet.targetOf(part))));
    updates.push(() => { select.value = sheet.targetOf(part)?.id ?? ''; });
    return maps.length > 1 ? h('label.named-select', {}, '対象のマップフレーム', select) : null;
  };

  // ---- いくつかのパーツに共通の、枠線・背景・ハロー ----

  /** 「付ける」のチェックと、付けたときだけ変えられる設定の組 */
  const group = (title, key, label, ...fields) => {
    const inner = h('fieldset.plain', {}, fields);
    updates.push(() => { inner.disabled = !part[key]; });
    return h('fieldset', {}, h('legend', {}, title), check(key, label), inner);
  };
  const frame = () => group('枠線', 'frame', '枠線を付ける', color('line', '線の色'), amount('thickness', '線の太さ', THICKNESSES, 0.05, 'mm'));
  const ground = () => group('背景', 'ground', '背景を塗る', color('fill', '背景の色'), slider(updates, part, (changes) => set(changes, 'fillOpacity'), ['不透明度', 'fillOpacity', 0, 100, 5, percent, 100]));
  const halo = () => group('ハロー', 'halo', 'ハローを付ける', color('haloColor', 'ハローの色'), amount('haloWidth', 'ハローの幅', HALOS, 0.1, 'mm'));
  const pad = () => amount('pad', '内側の余白', PADS, 0.5, 'mm');

  // ---- 凡例に出すレイヤ ----

  /** レイヤの一覧（チェック：出す・出さない、並べ替え）と、選んだレイヤの設定 */
  const legendLayers = () => {
    let layers = [], shownNow = '';
    const find = (uid) => layers.find((layer) => layer.uid === uid), chosen = () => find(list.chosen);
    const setRow = (layer, changes, key = null) => set({ rows: { ...part.rows, [layer.uid]: { ...part.rows[layer.uid], ...changes } } }, key);
    const list = sortList('ul.legend-layers', '凡例に出すレイヤ', { onMove: (order) => set({ order }), onChoose: () => showRow() });
    const up = button('↑ 上へ', () => list.moveBy(-1)), down = button('↓ 下へ', () => list.moveBy(1)), byLayers = button('レイヤ順', () => set({ order: [] }));
    byLayers.title = 'レイヤパネルと同じ順に戻します';

    const box = (label, key) => { const input = h('input', { type: 'checkbox', onchange: () => setRow(chosen(), { [key]: input.checked }) }); return { input, node: h('label.check', {}, input, label) }; };
    const title = h('legend'), named = box('レイヤ名を表示する', 'named'), only = box('マップフレームに表示されるアイテムのみ', 'only');
    const name = h('input', { type: 'text', spellcheck: false, autocomplete: 'off', oninput: () => setRow(chosen(), { name: name.value }, 'name') }), nameRow = h('label.field', {}, '表示名', name);
    const detail = h('fieldset', {}, title, named.node, nameRow, h('div.with-info', {}, only.node, info('マップフレームに表示されるアイテムのみ', 'マップフレームの範囲にある、カテゴリや階級だけを出します。')));
    const showRow = () => {
      const layer = chosen();
      up.disabled = !list.canMove(-1);
      down.disabled = !list.canMove(1);
      detail.hidden = !layer;
      if (!layer) return;
      const row = rowOf(part, layer);
      title.textContent = `「${layer.name}」の設定`;
      detail.disabled = !row.shown;
      named.input.checked = row.named;
      only.input.checked = row.only;
      name.disabled = !row.named;
      name.placeholder = layer.name;
      if (name.value !== row.name) name.value = row.name;
    };
    updates.push(() => {
      layers = layersFor(project, part);
      const rows = layers.map((layer) => ({ layer, ...rowOf(part, layer) })), now = JSON.stringify(rows.map(({ layer, shown, name: other }) => [layer.uid, layer.name, shown, other]));
      if (!chosen()) list.choose(layers.find((layer) => rowOf(part, layer).shown)?.uid);
      if (now !== shownNow) {
        shownNow = now;
        list.show(rows.map(({ layer, shown, name: other }) => ({ key: layer.uid, title: layer.name, cells: [
          h('input', { type: 'checkbox', checked: shown, 'aria-label': `「${layer.name}」を凡例に出す`, onchange: (ev) => setRow(layer, { shown: ev.target.checked }) }),
          h('span.sort-name', {}, other || layer.name),
        ] })));
      }
      empty.hidden = layers.length > 0;
      byLayers.disabled = !part.order.length;
      showRow();
    });
    const empty = h('p.small', {}, '表示中のレイヤがありません。');
    return [
      h('fieldset', {}, h('legend', {}, '凡例に出すレイヤ', info('凡例に出すレイヤ', 'ここでの表示と並び順は、凡例だけに効きます（地図は変わりません）。')),
        h('div.buttons', {}, up, down, byLayers), list.node, empty),
      detail,
    ];
  };

  const forms = {
    map: () => {
      const scale = scaleField(paper), move = button('', () => paper.activate(!paper.isActive)), follow = button('マップの表示に合わせる', () => paper.followMap()), whole = button('全体を入れる', () => paper.showAll());
      const explained = (node, text) => h('div.with-info', {}, node, info(node.textContent, text));
      updates.push(scale.sync, () => {
        move.textContent = paper.isActive ? '地図の移動を終える' : '地図を動かす';
        [move, follow, whole].forEach((each) => { each.disabled = !part.center; });
      });
      return [scale.node, h('div.stack', {}, move,
        explained(follow, '「マップ」タブで見えている所を、枠に収まる、切りのよい縮尺で映します。'),
        explained(whole, '表示中のレイヤが、すべて枠に収まる場所と縮尺にします。')), frame()];
    },
    north: () => {
      const buttons = NORTH_DESIGNS.map(([design, label]) => h('button', { type: 'button', title: label, 'aria-label': label, onclick: () => set({ design }) }, canvasOf(...MARK_BOX, northMark(design, ...MARK_BOX))));
      updates.push(() => buttons.forEach((each, i) => each.setAttribute('aria-pressed', String(NORTH_DESIGNS[i][0] === part.design))));
      const size = amount('h', '高さ', NORTH_SIZES, 1, 'mm', () => part.h, (tall) => { const { x, y, w, h: before } = part, wide = w * tall / before; return { x: x + (w - wide) / 2, y: y + (before - tall) / 2, w: wide, h: tall }; });
      return [h('div.mark-choices', { role: 'group', 'aria-label': '方位記号の形' }, buttons), size, halo(), frame(), ground()];
    },
    scalebar: () => [choice('unit', '単位', [['m', 'm'], ['km', 'km']]), amount('count', '目盛りの数', COUNTS, 1, ''), choice('look', '形', BAR_LOOKS), check('ratio', '縮尺の数字を表示する'), target(), fontSize(), halo(), frame(), ground()],
    legend: () => {
      const shrunk = h('p.small');
      updates.push(() => {
        const size = paper.shrunkSize(part);
        shrunk.hidden = !size;
        if (size) shrunk.textContent = `用紙に入りきらないため、${short(+size.toFixed(1))} pt に縮小しています。`;
      });
      return [words('title', '凡例のタイトル', '（なし）', 'input'), ...legendLayers(), fontSize(), shrunk, choice('columns', '列の数', COLUMNS), target(), halo(), pad(), frame(), ground()];
    },
    text: () => [words('text', '文字', '図面のタイトル、メモや説明など'), fontSize(), color('color', '文字の色'), check('bold', '太字'), choice('align', 'そろえ', ALIGNS), halo(), pad(), frame(), ground()],
    polygon: () => [frame(), ground()],
    credit: () => {
      const { node, sync } = segmented('文の作り方', [[false, '自動で作る'], [true, '自分で書く']], (own) => set({ own, ...(own && !part.text && { text: creditText({ ...part, own: false }, project) }) }));
      const auto = h('div.stack', {}, check('sources', '出典'), check('crs', '座標系'), check('date', '作成日'), words('note', '追記', '作成者・所属など')), own = words('text', '文字', '出典：…');
      updates.push(() => {
        sync(part.own);
        auto.hidden = part.own;
        own.hidden = !part.own;
      });
      return [node, auto, own, fontSize(), choice('align', 'そろえ', ALIGNS), halo(), pad(), frame(), ground()];
    },
  };

  const title = h('h3.info-heading');
  updates.push(() => { title.textContent = sheet.nameOf(part); });
  return { nodes: [title, ...forms[part.type]().filter(Boolean), h('div.buttons.part-buttons', {}, button('パーツを削除', () => sheet.remove(part)))], sync: runAll(updates) };
}

/** 用紙の設定と、レイアウトの名前 */
function sheetForm({ book, sheet }) {
  const name = h('input', { type: 'text', maxLength: LONGEST, spellcheck: false, autocomplete: 'off', onchange: () => { book.rename(book.current.id, name.value); name.value = book.current.name; } });
  const updates = [], [min, max] = MARGINS, size = h('p.small'), border = h('input', { type: 'checkbox', onchange: () => sheet.setMargin({ border: border.checked }) });
  const paper = segmented('用紙の大きさ', [['A4', 'A4'], ['A3', 'A3']], (name) => sheet.setPaper(name, sheet.landscape)), turn = segmented('用紙の向き', [[false, '縦'], [true, '横']], (landscape) => sheet.setPaper(sheet.paper, landscape));
  const margin = slider(updates, sheet, (changes) => sheet.setMargin(changes, 'margin'), ['余白', 'margin', min, max, 1, (value) => `${value} mm`]);
  updates.push(() => {
    if (document.activeElement !== name) name.value = book.current.name;
    paper.sync(sheet.paper);
    turn.sync(sheet.landscape);
    size.textContent = `${sheet.size.join(' × ')} mm`;
    border.checked = sheet.border;
  });
  return {
    nodes: [
      h('h3.info-heading', {}, '用紙'), h('label.field', {}, 'レイアウト名', name), h('div.named-select', {}, '大きさ', paper.node), h('div.named-select', {}, '向き', turn.node), size, margin, h('label.check', {}, border, '図枠を印刷する'),
    ],
    sync: runAll(updates),
  };
}
