/**
 * レイヤプロパティの画面：左に項目の一覧、右にその中身。題のドラッグで動かせ、端や角のドラッグで大きさが変わる（地図を見ながら設定できるように、細めの窓で開く）。
 *  見た目などの変更は、その場で地図に表れる。「適用」で決まり、「キャンセル」で、開いたとき（または最後に「適用」したとき）に戻る。
 */
import { crsObstacle } from '../app/layer-crs.js';
import { chosenEncoding, encodingChoices, encodingObstacle, setEncoding } from '../app/layer-encoding.js';
import { getCrs } from '../core/crs.js';
import { ENCODINGS } from '../io/text.js';
import { option, table } from './dialog.js';
import { h } from './dom.js';
import { showHelp } from './help.js';
import { icon } from './icons.js';
import { info } from './info.js';
import { fieldRows, filePath, layerInfo } from './layer-info.js';
import { menuItems, opensMenu } from './menu.js';
import { copyNotices } from './messages.js';
import { kindField } from './raster-form.js';
import { labelForm, styleFileBox, styleForm } from './style-form.js';
import { makeWindow } from './window-frame.js';

const green = (title, ...body) => h('section.property-section', {}, h('h3', {}, title), body);
const PAGES = {
  info: ['情報', 'info', infoPage], source: ['ソース', 'file', sourcePage], style: ['シンボロジ', 'style', (layer, app) => formPage(styleForm(layer, app.project, app.view), layer.type === 'dem' ? kindField(layer, app.loader) : null)],
  labels: ['ラベル', 'label', (layer, app) => formPage(labelForm(layer, app.project))], fields: ['フィールド', 'table', fieldsPage],
};
const LOOK_PAGES = ['style', 'labels'];                              // 一番下に「スタイルファイル」の欄を出すページ
const PAGES_OF = { vector: ['info', 'source', 'style', 'labels', 'fields'], dem: ['info', 'source', 'style'], photo: ['info', 'source', 'style'], tile: ['info', 'style'], flow: ['info', 'style'] };
const ENCODING_HELP = [
  '選び直すと、元のファイルから属性を読み直します。選んだ文字コードは、プロジェクト（.ygis）に記録します。',
  '自動判別では、ファイルの中身を調べます。UTF-8 として正しければ UTF-8、そうでなければ Shift_JIS です。',
  '半角の英数字だけのときは、文字コードのファイル（.cpg）に従います。EUC-JP になるのは、.cpg にそう書いてあるときだけです。',
];
const FRAME = { key: 'propertyWindow', size: [640, 620], least: [420, 300] };      // 窓の大きさ px
let lastPage = 'info';

export function showLayerProperties(layer, app) {
  const { project, commands, editor } = app, pages = PAGES_OF[layer.type];
  /** 画面の中で変えられる設定（キャンセルで戻す） */
  const remember = () => ({ name: layer.name, kind: layer.kind, opacity: layer.opacity, style: { ...layer.style } });
  let kept = remember(), page = pages.includes(lastPage) ? lastPage : 'info', sync = null, shownKind = null;

  const heading = h('h2', { title: 'ドラッグ：動かす\nダブルクリック：初めの大きさと位置に戻す' }), body = h('div.property-page'), search = h('input', { type: 'text', placeholder: '検索…', 'aria-label': '項目の検索', autocomplete: 'off' });
  /** スタイルファイルやレイヤの保存の結果。地図のお知らせはこの窓の後ろに隠れるので、窓の下のほうにも出す。次にボタンを押すまで残す */
  const result = h('p.small.property-result', { role: 'status' }), report = (kind, title, text = '') => {
    result.classList.toggle('problem', kind === 'error');
    result.textContent = [result.textContent, title, text].flat().filter(Boolean).join('\n');
  };
  const files = h('div.property-files', {}, styleFileBox(layer, project, report));
  const tabs = pages.map((id) => {
    const [label, name] = PAGES[id];
    return h('button.property-tab', { type: 'button', title: label, onclick: () => { page = id; show(); } }, icon(name), label);
  });
  const show = () => {
    lastPage = page;
    heading.textContent = `レイヤプロパティ — ${layer.name} — ${PAGES[page][0]}`;
    tabs.forEach((tab, i) => tab.setAttribute('aria-current', String(pages[i] === page)));
    const made = PAGES[page][2](layer, app);
    sync = made.sync ?? null;
    shownKind = layer.kind;
    files.hidden = !files.firstChild || !LOOK_PAGES.includes(page);
    body.replaceChildren(...made.nodes, files);
    body.scrollTop = 0;
    sync?.();
  };
  search.addEventListener('input', () => {
    const word = search.value.normalize('NFKC').trim().toLowerCase();
    // 項目の名前だけでなく、中の文字からも探す
    tabs.forEach((tab, i) => { tab.hidden = !!word && !`${PAGES[pages[i]][0]}${h('div', {}, PAGES[pages[i]][2](layer, app).nodes).textContent}`.toLowerCase().includes(word); });
  });

  const restore = () => {
    if (layer.name !== kept.name) project.rename(layer, kept.name);
    if (layer.kind !== kept.kind) project.setKind(layer, kept.kind);
    if (layer.style) project.setStyle(layer, kept.style);
    project.setDisplay(layer, { opacity: kept.opacity });
  };
  const changed = () => JSON.stringify(remember()) !== JSON.stringify(kept);
  const button = (label, run, selector = 'button') => h(selector, { type: 'button', onclick: run }, label);
  const styles = opensMenu(h('button', { type: 'button', hidden: !files.firstChild }, 'スタイル ▾'), () => menuItems(commands, ['copyStyle', 'pasteStyle', null, 'resetStyle']));
  const dialog = h('dialog.layer-properties', { 'aria-label': 'レイヤプロパティ' },
    heading,
    h('div.property-main', {}, h('nav.property-nav', {}, search, tabs), body),
    result,
    h('div.dialog-actions', {}, button('ヘルプ', showHelp), styles, h('span.gap'), button('適用', () => { kept = remember(); }), button('キャンセル', () => dialog.close()), button('OK', () => { kept = remember(); dialog.close(); }, 'button.primary')));
  const stops = [
    project.on('style', (item) => { if (item === layer) (sync && shownKind === layer.kind ? sync : show)(); }),
    project.on('data', (data) => { if (data === layer.data && page !== 'fields') show(); }),
    editor.on('change', () => { if (page === 'fields') sync(); }),           // 編集の開始・終了、フィールドの増減、保存
  ];
  copyNotices(report);
  dialog.addEventListener('click', ({ target }) => { if (target.closest('button')) result.textContent = ''; }, { capture: true });
  dialog.addEventListener('close', () => {
    stops.forEach((stop) => stop());
    copyNotices(null);
    if (changed() && project.layers.includes(layer)) restore();
    dialog.remove();
  });
  document.body.append(dialog);
  makeWindow(dialog, heading, FRAME);
  show();
  dialog.showModal();
}

const formPage = ({ nodes, sync }, first = null) => ({ nodes: [h('div.property-form', {}, first, nodes)], sync });

/** 情報：ファイル・データ・座標系の詳しい内容 */
function infoPage(layer, app) {
  const sections = layerInfo(layer, app.project), nodes = sections.map(([title, rows]) => green(title, table(rows, 'table.info')));
  if (layer.source) {
    const cell = h('td', {}, '…');
    nodes[0].querySelector('table').rows[0].after(h('tr', {}, h('th', {}, 'パス'), cell));
    filePath(layer).then((path) => { cell.replaceChildren(...(path ? [path] : ['分かりません', info('ファイルの場所', '親のフォルダを「お気に入り」に登録すると、場所が出ます（ブラウザの決まりで、そのままでは分かりません）。')])); });
  }
  return { nodes };
}

/** 文字コードの選び直し（.dbf と CSV だけ） */
function encodingSection(layer, app) {
  const { data } = layer, obstacle = encodingObstacle(layer), chosen = chosenEncoding(layer);
  return green('属性の文字コード', h('label.field', {}, '文字コード', h('select', { disabled: !!obstacle, onchange: ({ target }) => setEncoding(layer, target.value, app) }, encodingChoices(layer).map(([id, label]) => option(id, id || chosen ? label : `${label}（${ENCODINGS[data.encoding]}）`, id === chosen)))),
    h('p.small', {}, obstacle || '属性の文字が化けているときに、選び直してください。', info('文字コード', ...ENCODING_HELP)));
}

/** ソース：名前・座標系・文字コード・種類 */
function sourcePage(layer, app) {
  const { project, loader } = app, crs = getCrs(layer.epsg), obstacle = crsObstacle(layer, app);
  const name = h('input', { type: 'text', value: layer.name, autocomplete: 'off', onchange: () => { if (name.value.trim()) project.rename(layer, name.value.trim()); else name.value = layer.name; } });
  const nodes = [
    green('設定', h('label.field', {}, 'レイヤ名', name),
      layer.type === 'dem' ? kindField(layer, loader) : null),
    green('このレイヤの座標参照系（CRS）', h('p', {}, `EPSG:${crs.epsg} — ${crs.name}`, info('座標系を選び直すと', '座標の値は変えずに、読み方だけが変わります。別の座標系に変換するときは、エクスポートを使ってください。')),
      layer.data?.crsAssumed ? h('p.small', {}, '⚠ YGIS が仮に決めた座標系です。') : null,
      h('div', {}, h('button', { type: 'button', disabled: !!obstacle, onclick: () => app.commands.run('layerCrs') }, '座標系を選び直す…')),
      obstacle ? h('p.small', {}, obstacle) : null),
    layer.data?.encoding ? encodingSection(layer, app) : null,
  ].filter(Boolean);
  return { nodes };
}

/** フィールド：編集のボタン（編集モード切替・レイヤ保存・追加・削除）と、一覧。編集の様子が変わるたびに、sync でそろえる */
function fieldsPage(layer, { commands, editor, project }) {
  /** 4つが1行に収まるように、名前の後ろの「…」は省く */
  const button = (id, run = () => commands.run(id)) => h('button.with-icon', { type: 'button', title: commands.tooltip(id), onclick: run }, icon(commands.get(id).icon), commands.get(id).label.replace('…', ''));
  const edit = button('toggleEdit', () => { project.select(layer); commands.run('toggleEdit'); }), others = ['saveEdits', 'addField', 'removeField'].map((id) => [id, button(id)]), [save, add, remove] = others.map(([, node]) => node);
  const note = h('p.small', {}, '保存していない変更があります。'), list = h('div');
  const sync = () => {
    const editing = editor.isEditing(layer);
    edit.setAttribute('aria-pressed', String(editing));
    others.forEach(([id, node]) => { node.disabled = !editing || !commands.isEnabled(id); });
    note.hidden = !editing || !editor.dirty;
    list.replaceChildren(layer.fields.length ? h('table.grid', {}, h('tr', {}, ['番号', '名前', '型', '長さ', '小数'].map((label) => h('th', {}, label))), fieldRows(layer).map((row) => h('tr', {}, row.map((value) => h('td', {}, String(value)))))) : h('p.small', {}, 'フィールドがありません。'));
  };
  sync();
  return { nodes: [green('フィールド', h('div.field-buttons', {}, h('div.buttons.left', {}, edit, save), h('div.buttons.left', {}, add, remove)), note, list)], sync };
}
