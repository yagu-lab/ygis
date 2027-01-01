/** 「CSVテキストレイヤを追加」の画面：表の読み方（文字コード・区切り文字・座標の有無と、そのフィールド・座標系）を、先頭の数行を見ながら決めてもらう */
import { isPlane } from '../core/crs.js';
import { explain } from '../core/problem.js';
import { setSetting } from '../core/settings.js';
import { DELIMITERS, doubtOf, guessColumns, guessTable, headOf } from '../io/csv.js';
import { pickFiles, sortOut, UNREADABLE } from '../io/open-files.js';
import { ENCODINGS } from '../io/text.js';
import { CANCEL, openDialog, option } from './dialog.js';
import { crsOptions, lastCrs } from './dialogs.js';
import { h } from './dom.js';
import { button } from './form-parts.js';
import { icon } from './icons.js';
import { info } from './info.js';

const ROWS = 5, MOST_CELLS = 60;       // プレビューに出す行と列の数
const AXES = ['x', 'y', 'z'];
const SWAPPED = '測量の並び（X が北向き）とみて、X と Y を入れ替えています。';

/**
 * job：CSV の1組（io/open-files.js）、mark：題に添える文字（「（1/3）」など）、epsg・extent：いまの地図の座標系と範囲（まだなければ null）
 * → { job（ファイルを選び直したら、その1組）, table（読み方の設定。io/csv.js）, epsg（座標のない表なら null） }（キャンセルは null）。読み取れないファイルは、理由を持つエラー
 * 座標らしいフィールドがなければ、「ジオメトリなし」を選んでおく（表として読んだものを、点として読み直すとき＝job.table が null のときは、いつも「ポイント座標」）
 */
export async function askTable(job, { mark = '', epsg = null, extent = null }) {
  let current, bytes, head;                                        // いまのファイルと、その中身・先頭の部分
  const chosen = { shape: false, axes: false, crs: false };                      // 自分で選んだか（選んだものは、ほかの設定を変えても残す）
  const plane = epsg ?? lastCrs();

  const name = h('strong.folder-name'), problem = h('p.problem', { role: 'alert' }), note = h('p.small'), preview = h('div.csv-preview', { tabIndex: 0, role: 'region', 'aria-label': 'プレビュー' });
  const listOf = (names) => h('select', { onchange: () => reread() }, Object.entries(names).map(([value, label]) => option(value, label)));
  const encoding = listOf(ENCODINGS), delimiter = listOf(DELIMITERS), header = h('input', { type: 'checkbox', onchange: () => reread() });
  const pickAxis = () => { chosen.axes = true; note.textContent = ''; show(); };
  const axes = Object.fromEntries(AXES.map((axis) => [axis, h('select', { id: `csv-${axis}`, onchange: pickAxis })]));
  const shape = h('select', { id: 'csv-shape', onchange: () => { chosen.shape = true; show(); } }, option('point', 'ポイント座標'), option('', 'ジオメトリなし（表だけ）'));
  const crs = h('select', { id: 'csv-crs', onchange: () => { chosen.crs = true; show(); } }, crsOptions(plane, true));
  const swap = h('button.csv-swap', { type: 'button', title: 'X と Y を入れ替える', 'aria-label': 'X と Y を入れ替える', onclick: () => {
    [axes.x.value, axes.y.value] = [axes.y.value, axes.x.value];
    pickAxis();
  } }, icon('swap'));

  const settings = () => ({ encoding: encoding.value, delimiter: delimiter.value, header: header.checked, ...Object.fromEntries(AXES.map((axis) => [axis, shape.value && axes[axis].value])) });

  /** 先頭の部分を、いまの設定で読み直して、座標のフィールドと座標系の見当をつけ直す */
  const reread = () => {
    const picked = AXES.map((axis) => axes[axis].selectedIndex), before = head?.names.length;
    head = headOf(bytes, settings());
    const guess = guessColumns(head, { plane, near: epsg && extent });
    for (const axis of AXES) axes[axis].replaceChildren(option('', axis === 'z' ? 'なし' : '選んでください'), ...head.names.map((each) => option(each, each)));
    const isKept = chosen.axes && head.names.length === before;
    AXES.forEach((axis, i) => { if (isKept) axes[axis].selectedIndex = picked[i]; else axes[axis].value = guess[axis]; });
    chosen.axes = isKept;
    if (!chosen.crs) crs.value = guess.epsg;
    if (!chosen.shape) shape.value = guess.x || current.table === null ? 'point' : '';
    note.textContent = guess.isSwapped && !isKept ? SWAPPED : '';
    show();
  };

  /** プレビューの表と注意を、いまの選び方に合わせる */
  const show = () => {
    const { x, y, z } = settings(), titles = { [z]: 'Z', [y]: 'Y', [x]: 'X' }, names = head.names.slice(0, MOST_CELLS);
    preview.replaceChildren(h('table', {},
      h('tr', {}, names.map((each) => h('th', { title: each }, each && titles[each] ? h('span.axis', {}, titles[each]) : null, each))),
      head.rows.slice(0, ROWS).map(({ cells }) => h('tr', {}, names.map((each, k) => h('td', { title: cells[k] ?? '', className: titles[each] ? 'is-axis' : '' }, cells[k] ?? ''))))));
    places.hidden = !shape.value;
    problem.textContent = x && y ? doubtOf(head, { x, y, epsg: +crs.value }) : '';
  };

  const use = async (next) => {
    const given = new Uint8Array(await next.file.arrayBuffer()), guess = guessTable(given);
    [current, bytes] = [next, given];
    name.textContent = name.title = next.file.name;
    Object.assign(chosen, { shape: false, axes: false, crs: false });
    encoding.value = guess.encoding;
    delimiter.value = guess.delimiter;
    header.checked = guess.header;
    reread();
  };
  const again = async () => {
    const entries = await pickFiles('csv', current.source.files[0].handle);
    if (!entries.length) return;
    try {
      await use((await sortOut(entries)).jobs[0]);
    } catch (error) {
      problem.textContent = `${entries[0].file.name}：${explain(error, UNREADABLE)}`;
    }
  };
  const places = h('div.csv-axes', {},
    h('label', { htmlFor: axes.x.id }, 'Xフィールド（経度 / 東距）'), axes.x, swap, h('label', { htmlFor: axes.y.id }, 'Yフィールド（緯度 / 北距）'), axes.y,
    h('span.with-info', {}, h('label', { htmlFor: axes.z.id }, 'Zフィールド（標高）'), info('Zフィールド', '3D 表示で、点をこの標高（m）に置きます。「なし」のときは、地面の上に置きます。')), axes.z,
    h('label', { htmlFor: crs.id }, '座標参照系（CRS）'), crs, note);
  await use(job);

  const done = await openDialog(`CSVテキストレイヤを追加${mark}`, [
    h('div.folder-row', {}, name, button('選び直す…', again)),
    h('div.csv-columns', {}, h('label.field', {}, '文字コード', encoding), h('label.field', {}, '区切り文字', delimiter)),
    h('label.check', {}, header, '1行目はフィールド名'),
    h('div.field', {}, 'プレビュー', preview),
    h('div.field', {}, h('div.with-info', {}, h('label', { htmlFor: shape.id }, 'ジオメトリ定義'),
      info('ジオメトリ定義', '座標のフィールドがある表は、「ポイント座標」で、点のレイヤになります。', '座標のない表は、「ジオメトリなし」で、表のレイヤになります。地図には出ませんが、属性テーブルで見たり、「テーブル結合」の相手に選んだりできます。')), shape),
    places, problem,
  ], [CANCEL, ['追加', () => {
    const { x, y } = settings();
    if (!shape.value || (x && y && x !== y)) return true;
    problem.textContent = x && y ? 'X と Y には、別のフィールドを選んでください。' : 'X と Y のフィールドを選んでください。';
    return undefined;
  }, true]], 'csv');
  if (!done) return null;
  const chosenCrs = shape.value ? +crs.value : null;
  if (isPlane(chosenCrs)) setSetting('lastCrs', chosenCrs);
  return { job: current, table: settings(), epsg: chosenCrs };
}
