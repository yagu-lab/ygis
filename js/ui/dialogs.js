/** 確認・選択の小窓 */
import { TERRAIN_FIELDS } from '../analysis/measure.js';
import { getCrs, isPlane, otherList, planeList } from '../core/crs.js';
import { num } from '../core/format.js';
import { getSetting, setSetting } from '../core/settings.js';
import { fitsEncoding } from '../io/dbf.js';
import { CANCEL, openDialog, option, table } from './dialog.js';
import { h } from './dom.js';
import { info } from './info.js';
import { PICKING, savePlace } from './save-place.js';

const LISTED = 10;                     // 削除の確認で、名前を並べる数（残りは「ほか n 個」）

/** 一覧に出す、平面直角座標系のほかの座標系の名前 */
export const crsLabel = (epsg) => `${getCrs(epsg).name}（EPSG:${epsg}）`;

/** 座標系の選択肢：平面直角座標系の第1系〜第19系 × JGD2011・JGD2000 の38種類。initial：選んでおくもの、geographic：緯度・経度（WGS84）も、others：JGD の緯度・経度と UTM も出すか */
export function crsOptions(initial, geographic = false, others = false) {
  const item = ({ epsg: code, zone, datum, area }) => option(code, `第${zone}系（${others ? `${datum} / ` : ''}EPSG:${code}） ${area}`, code === initial);
  const group = (label, datum) => h('optgroup', { label }, planeList.filter((crs) => crs.datum === datum).map(item));
  return [geographic ? option(4326, 'WGS84（緯度・経度 / EPSG:4326）', initial === 4326) : null, group('JGD2011（2011年以降の測量）', 'JGD2011'), group('JGD2000（2002〜2011年ごろの測量）', 'JGD2000'),
    others ? h('optgroup', { label: 'そのほか' }, otherList.filter(({ epsg }) => epsg !== 4326).map(({ epsg }) => option(epsg, crsLabel(epsg), epsg === initial))) : null];
}

/** 属性の文字コードの選択肢（はじめは Shift_JIS。森林や行政の実務のデータに合わせる） */
export const encodingOptions = () => [option('shift_jis', 'Shift_JIS'), option('utf-8', 'UTF-8')];

/** 前に選んだ座標系 */
export const lastCrs = () => getSetting('lastCrs', 6673);

/**
 * 座標系を選んでもらう → EPSG コード（キャンセルは null）。text：題だけでは分からないときの説明
 * epsg：最初に選んでおく座標系（省略すると、前に選んだもの）、geographic：緯度・経度も選べるようにするか
 */
export async function askCrs({ title, text, epsg, geographic = false }) {
  const list = h('select', { id: 'crs-list' }, crsOptions(epsg ?? lastCrs(), geographic));
  const chosen = await openDialog(title, [text && h('p', {}, text), h('div.field', {}, h('div.with-info', {}, h('label', { htmlFor: list.id }, geographic ? '座標系' : '平面直角座標系'),
    info('古いデータの座標系', '2002年3月より前のデータは、旧日本測地系（Tokyo Datum）のことがあります。約 400 m ずれるので、先に QGIS などで変換してください。')), list)], [
    CANCEL, ['OK', () => +list.value, true],
  ]);
  if (isPlane(chosen)) setSetting('lastCrs', chosen);
  return chosen;
}

/** 取り除いてよいか。nodes：レイヤかグループの一覧、unsaved：保存していない編集がなくなるか */
export function confirmRemove(nodes, unsaved) {
  const [node] = nodes, inside = ({ type, layers }) => (type === 'group' ? `（グループ。中の ${layers.length} レイヤごと）` : ''), rest = nodes.length - LISTED;
  return openDialog(nodes.length === 1 && node.type === 'group' ? 'グループの削除' : 'レイヤの削除', [
    ...(nodes.length > 1 ? [
      h('p', {}, `次の ${nodes.length} 個を削除します（元のファイルは消えません）。`),
      h('ul', {}, nodes.slice(0, LISTED).map((each) => h('li', {}, each.name, inside(each))), rest > 0 ? h('li', {}, `ほか ${rest} 個`) : null),
    ] : [h('p', {}, node.type === 'group' ? `グループ「${node.name}」を、中の ${node.layers.length} レイヤごと削除します（元のファイルは消えません）。` : `「${node.name}」を削除します（元のファイルは消えません）。`)]),
    unsaved ? h('p.problem', {}, '保存していない編集も、なくなります。') : null,
  ], [['キャンセル', () => false], ['削除', () => true, true]]);
}

/** 印刷レイアウトを消してよいか。count：置いてあるパーツの数 */
export const confirmRemoveLayout = (name, count) => openDialog('レイアウトの削除', [
  h('p', {}, `「${name}」を、${count} 個のパーツごと削除します。元には戻せません。`),
], [['キャンセル', () => false], ['削除', () => true, true]]);

/** 保存していない変更があるとき → 'save' 'discard' null（キャンセル） */
export const askSave = () => openDialog('プロジェクトの保存', [
  h('p', {}, '保存していない変更があります。'),
], [CANCEL, ['保存しない', () => 'discard'], ['保存', () => 'save', true]]);

/** 名前を入力してもらう（キャンセル・空欄は null） */
export function askName(title, name) {
  const input = h('input', { type: 'text', value: name });
  const answer = openDialog(title, [h('label.field', {}, '名前', input)],
    [CANCEL, ['OK', () => input.value.trim() || null, true]]);
  input.select();
  return answer;
}

/** XYZ タイルの接続先を入力してもらう → { name, url, min, max, credit }（キャンセルは null） */
export function askConnection(connection) {
  const { name = '', url = '', min = 0, max = 18, credit = '' } = connection ?? {};
  const text = (value, placeholder) => h('input', { type: 'text', value, placeholder, autocomplete: 'off', spellcheck: false });
  const zoom = (value) => h('input', { type: 'number', min: 0, max: 24, step: 1, value });
  const fields = { name: text(name, '例：県の CS立体図'), url: text(url, 'https://…/{z}/{x}/{y}.png'), min: zoom(min), max: zoom(max), credit: text(credit, '例：○○県（CC BY 4.0）') };
  const problem = h('p.problem', { role: 'alert' });
  const read = () => {
    const values = { name: fields.name.value.trim(), url: fields.url.value.trim().replace(/%7B/gi, '{').replace(/%7D/gi, '}'),
      min: fields.min.valueAsNumber, max: fields.max.valueAsNumber, credit: fields.credit.value.trim() };
    const inRange = [values.min, values.max].every((z) => Number.isInteger(z) && z >= 0 && z <= 24);
    problem.textContent = !/^https?:\/\/./.test(values.url) ? 'URL は https:// から始めてください。'
      : !(/\{q\}/.test(values.url) || (/\{z\}/.test(values.url) && /\{x\}/.test(values.url) && /\{-?y\}/.test(values.url))) ? 'URL の中に {z}・{x}・{y} が必要です。'
        : !inRange || values.min > values.max ? 'ズームレベルは、0〜24 の整数（最小 ≦ 最大）で入れてください。' : '';
    if (problem.textContent) return undefined;
    return { ...values, name: values.name || new URL(values.url).hostname };
  };
  return openDialog(connection ? 'XYZ 接続の編集' : '新しい XYZ 接続', [
    h('label.field', {}, '名前', fields.name),
    h('label.field', {}, 'URL', fields.url),
    h('div.pair', {}, h('label.field', {}, '最小ズームレベル', fields.min), '〜', h('label.field', {}, '最大ズームレベル', fields.max)),
    h('label.field', {}, '出典', fields.credit),
    problem,
  ], [CANCEL, [connection ? 'OK' : '追加', read, true]]);
}

const fileList = (names) => h('ul.file-list', {}, names.map((name) => h('li', {}, name)));

/** フォルダの登録で、ブラウザに断られる場所 */
export const NOT_ITSELF = '「デスクトップ」「書類」「ダウンロード」「ホーム」そのものと、それより上の階層（Windows の C ドライブそのものなど）は、ブラウザの決まりで登録できません。その中のフォルダを選んでください。';
/** 登録したフォルダを読む許可が、いつまで続くか */
export const HOW_LONG = 'アプリとしてインストールしてあれば、フォルダを読む許可は、次に開いたときも続きます。ブラウザのタブで使うときは、開き直すと確認が出ます。「サイトアクセス時は常に許可」を選ぶと、次からは出ません。';
const PLACES = [
  ['desktop', 'デスクトップの中のフォルダ'],
  ['documents', '書類（ドキュメント）の中のフォルダ'],
  ['downloads', 'ダウンロードの中のフォルダ'],
  ['', '外付けドライブ・USB メモリ・その他'],
];

/** お気に入りに登録するフォルダを、どこから選ぶか → folders.pick に渡す、最初に開く場所（'' は、前に選んだ所。キャンセルは null） */
export const askPlace = () => openDialog('お気に入りにフォルダを登録', (finish) => [
  h('p', {}, 'どこから選びますか？', info('登録できるフォルダ', PICKING, NOT_ITSELF, '上の階層のフォルダを1つ登録すると、その下のフォルダも、すべて対象になります。', HOW_LONG)),
  h('div.place-list', {}, PLACES.map(([place, name]) => h('button', { type: 'button', onclick: () => finish(place) }, name))),
], [CANCEL]);

/** 題と説明のある、選ぶボタン */
const choice = (title, about, onclick) => h('button', { type: 'button', onclick }, h('strong', {}, title), h('small', {}, about));

/** 元のファイルを開く許可を求める前の案内（ブラウザの確認画面は、ボタンを押した直後にしか出せない）。names：許可のいるフォルダかファイルの名前 */
export const askPermission = (names) => openDialog('元のファイルを開きます', [
  h('p', {}, '続けて出るブラウザの確認で、許可を選んでください。', info('ブラウザの確認', 'ブラウザは、開き直したあと、許可がないと、前に開いたファイルも読めません。', HOW_LONG)),
  fileList(names),
], [['キャンセル', () => false], ['ファイルを開く', () => true, true]]);

/** 登録したフォルダの中にない、いくつもの元のファイルを、どう許可するか → 'folder'（フォルダを登録して、まとめて）、'each'（1つずつ）、null（やめる）。problem：選んだフォルダで、足りなかったこと */
export const askFiles = (names, problem) => openDialog('元のファイルを開きます', (finish) => [
  problem ? h('p.problem', { role: 'alert' }, problem) : null,
  h('div.place-list', {},
    choice('フォルダを登録…', '上の階層のフォルダを1つ選ぶと、その下のファイルをまとめて開きます。次からは、確認が1回で済みます', () => finish('folder')),
    choice('1つずつ許可', `ブラウザの確認が、${names.length} 回続くことがあります`, () => finish('each'))),
  h('p', {}, '開くファイル', info('フォルダの登録', 'データをまとめている、上の階層のフォルダを選んでください。その下のどのフォルダのファイルも、まとめて開けます。', HOW_LONG, PICKING, NOT_ITSELF)),
  fileList(names),
], [CANCEL]);

/**
 * .shp や .tif が1つだけ渡されたときの案内 → true（フォルダを登録する。登録済みなら、読み取りを許可する）、false（図形のみ開く）、null（やめる）
 * jobs：渡されたもの（open-files.js の sortOut の組）、folder：登録してあるフォルダの名前、problem：うまくいかなかった理由
 */
export function askFolder(jobs, { folder, problem }) {
  const shapes = jobs.some(({ kind }) => kind === 'shp'), parts = shapes ? '属性・座標系' : '位置情報', name = jobs.length > 1 ? `${jobs.length} 件のファイル` : `${jobs[0].file.name} `;
  return openDialog(`${name}を開く`, (finish) => [
    problem ? h('p.problem', { role: 'alert' }, problem) : null,
    h('div.place-list', {},
      choice(folder ? 'フォルダを許可' : 'フォルダを登録…', `${parts}も一緒に読み込みます。${folder ? `登録済みの「${folder}」を、読めるようにします` : '次からは、下の階層も含めて、自動でそろえます'}`, () => finish(true)),
      shapes ? choice('図形のみ開く', '属性・座標系なしで、すぐに開きます', () => finish(false)) : null),
    h('p.small', {}, `${shapes ? '.shp・.shx・.dbf・.prj・.cpg' : '.tif と .tfw'} をまとめてドロップしても、一緒に読み込めます。`,
      info('フォルダの登録', 'ブラウザは、許可がないと、同じフォルダのほかのファイルを読めません。', '上の階層のフォルダを一度登録すると、次からは、その下のどのフォルダの .shp や .tif も、1つ開くだけで、付属のファイルを自動で読み込みます。', HOW_LONG, PICKING, NOT_ITSELF)),
  ], [CANCEL]);
}

/** 見つからないファイルの探し方を選んでもらう → 'folder' 'files' null（あとで） */
export const askRepair = (layers) => openDialog('データソースの修復', [
  h('p', {}, '次のレイヤの、元のファイルが見つかりません。'),
  h('table', {}, h('tr', {}, ['レイヤ', '元のファイル', '理由'].map((label) => h('th', {}, label))),
    layers.map((layer) => h('tr', {}, h('td', {}, layer.name), h('td', {}, layer.fileName), h('td', {}, layer.reason)))),
], [['あとで', () => null], ['ファイルを選ぶ…', () => 'files'], ['フォルダから探す…', () => 'folder', true]]);

/**
 * 書き出しの設定 → { format, epsg, encoding, terrain, addLayer, name（ファイル名）, folder（保存先のフォルダ。選べないブラウザでは null） }（キャンセルは null）
 * surface：地形の値の計算に使う地面（core/surface.js）、span：最大勾配を見る区間 m、
 * check(folder, name)：シェイプファイルを、そこに書いてよいか確かめる関数 → 使えない理由（使えるなら ''、上書きをやめたら null）
 */
export function askExport(layer, projectEpsg, { surface, span, check }) {
  const hasDem = surface.exists, saved = getSetting('export', {});
  const format = h('select', {}, option('shp', 'シェイプファイル（.shp 一式）'), option('geojson', 'GeoJSON（.geojson）'));
  const choices = new Map();
  if (isPlane(layer.epsg)) choices.set(layer.epsg, '元の座標系');
  if (!choices.has(projectEpsg)) choices.set(projectEpsg, '地図の座標系');
  const epsg = h('select', {}, [...choices].map(([code, label]) => option(code, `${label}：${getCrs(code).name} EPSG:${code}`)),
    option(4326, 'WGS84（緯度・経度）EPSG:4326'));
  const encoding = h('select', {}, encodingOptions());
  const terrain = h('input', { type: 'checkbox', disabled: !hasDem });        // 地物が多いと時間がかかるので、いつも、はずした状態から
  const addLayer = h('input', { type: 'checkbox', checked: true });
  format.value = saved.format ?? 'shp';
  epsg.value = saved.wgs84 ? 4326 : [...choices.keys()][0];

  const place = savePlace(layer.name), shapefileFields = [...place.nodes, h('label.field', {}, '文字コード', encoding)];
  const note = h('p.small'), problem = h('p.problem', { role: 'alert' });
  const unfit = h('p.problem', {}, 'Shift_JIS では書けない文字（絵文字など）が、「?」に置きかわります。UTF-8 なら、そのまま残せます。');
  let fits = null;
  /** 属性を、すべて Shift_JIS で書けるか（調べるのは1度だけ） */
  const fitsSjis = () => (fits ??= fitsEncoding(layer.fields, layer.features.map(({ values }) => values), 'shift_jis'));
  const fields = TERRAIN_FIELDS[layer.geometry];
  const fieldList = h('details', {}, h('summary', {}, '書き込むフィールド'),
    table(fields.map(([name, label]) => [name, label])), layer.geometry === 'line' ? h('p.small', {}, `最大勾配は ${span} m 区間の値です。`) : null);
  const sync = () => {
    const isShapefile = format.value === 'shp', notes = [];
    for (const field of shapefileFields) field.hidden = !isShapefile;
    problem.textContent = '';
    unfit.hidden = !isShapefile || encoding.value !== 'shift_jis' || fitsSjis();
    if (!isShapefile && +epsg.value !== 4326) notes.push('平面直角座標系の GeoJSON は、QGIS 以外では位置が合わないことがあります。');
    if (layer.data.extra) notes.push(`${layer.data.extra === 'Z' ? '点ごとの高さ（Z 値）' : '点ごとの計測値（M 値）'}は書き出されません。`);
    if (terrain.checked) notes.push(`計算に使う DEM：${surface.name}`);
    note.textContent = notes.join('\n');
    fieldList.hidden = !terrain.checked;
  };
  for (const input of [format, epsg, encoding, terrain]) input.onchange = sync;
  sync();

  return openDialog('名前を付けてエクスポート', [
    h('p', {}, `「${layer.name}」（${num(layer.features.length)} 件）を書き出します。`),
    h('label.field', {}, '形式', format),
    shapefileFields, unfit,
    h('label.field', {}, '出力する座標系', epsg),
    h('label.check', {}, terrain, `地形の計測値（斜距離・斜面積など）を属性に書き込む${hasDem ? '' : '（DEM が必要）'}`),
    fieldList,
    h('label.check', {}, addLayer, 'レイヤに追加する'),
    note, problem,
  ], [CANCEL, ['書き出す', async () => {
    const chosen = { format: format.value, epsg: +epsg.value, encoding: encoding.value, terrain: terrain.checked, addLayer: addLayer.checked, name: layer.name, folder: null };
    if (chosen.format === 'shp') {
      const { name } = place;
      problem.textContent = name ? '' : 'ファイル名を入れてください。';
      if (!name || !await place.settle()) return undefined;
      const trouble = place.folder ? await check(place.folder, name) : '';
      problem.textContent = trouble ?? '';
      if (trouble !== '') return undefined;
      Object.assign(chosen, { name, folder: place.folder });
    }
    setSetting('export', { format: chosen.format, wgs84: chosen.epsg === 4326 });      // 文字コード・地形の計測値・「レイヤに追加」は、いつも同じ初めの値から
    return chosen;
  }, true]]);
}

/** ラスタの書き出しの設定 → { area（'all' 全体、'view' 画面の範囲）, addLayer }（キャンセルは null）。hasView：画面の範囲を選べるか */
export function askRasterExport(layer, hasView) {
  const area = h('select', {}, option('all', 'レイヤ全体'), h('option', { value: 'view', disabled: !hasView }, `画面に見えている範囲${hasView ? '' : '（2D のときだけ）'}`)), addLayer = h('input', { type: 'checkbox' });
  return openDialog('名前を付けてラスタをエクスポート', [
    h('p', {}, `「${layer.name}」を GeoTIFF（.tif）に書き出します。`), h('label.field', {}, '範囲', area),
    h('label.check', {}, addLayer, 'レイヤに追加する'),
  ], [CANCEL, ['保存先を選ぶ…', () => ({ area: area.value, addLayer: addLayer.checked }), true]]);
}
