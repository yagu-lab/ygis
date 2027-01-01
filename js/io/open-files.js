/**
 * ファイルを開く：選択画面・ドラッグ＆ドロップ・フォルダから受け取ったファイルを仕分けて、レイヤとして読み込む。
 *  受け取ったファイル entry = { file, handle（元ファイルへの参照。使えないブラウザでは null）, ref（.ygis に記録した参照の番号）, inFolder（フォルダごと渡されたものの中にあったか） }
 *  レイヤには、あとで開き直せるように source を持たせる：
 *   { files: [{ name, size, lastModified, handle, ref }]（先頭が本体）, entry（ZIP の中の名前）, url（付属のサンプル）, table（CSV の読み方の設定。csv.js）, encoding（選び直した、属性の文字コード） }
 */
import { ask } from '../core/background.js';
import { detectFromText, refusal } from '../core/crs.js';
import { num } from '../core/format.js';
import { explain, Problem } from '../core/problem.js';
import { DemLayer, kindByName } from '../layers/dem-layer.js';
import { FeatureSet } from '../layers/feature-set.js';
import { PhotoLayer } from '../layers/photo-layer.js';
import { TableLayer } from '../layers/table-layer.js';
import { GEOMETRY_NAMES, VectorLayer } from '../layers/vector-layer.js';
import { headOf, readCsv, readTable } from './csv.js';
import { readDbf } from './dbf.js';
import { readGeoJson } from './geojson.js';
import { readKml } from './kml.js';
import { unlessCancelled } from './save-file.js';
import { readShp } from './shapefile.js';
import { decodeText } from './text.js';
import { unzip } from './zip.js';

const MAIN = { tif: 'dem', tiff: 'dem', shp: 'shp', geojson: 'geojson', json: 'geojson', kml: 'kml', kmz: 'kml', csv: 'csv', tsv: 'csv', zip: 'zip', ygis: 'project' };
const COMPANION = { tfw: 'world', tifw: 'world', tiffw: 'world', wld: 'world', prj: 'prj', dbf: 'dbf', cpg: 'cpg', shx: 'shx', qix: 'qix', sbn: 'sbn', sbx: 'sbx', yml: 'yml', qml: 'qml' };
const STYLES = ['.yml', '.qml'];                                 // 見た目だけのファイル。データの一部ではないので、レイヤの source には入れない
const MAPS = ['dem', 'shp', 'geojson', 'kml'];                    // 地図のデータと決まっている種類
const RASTER_PARTS = ['world', 'prj', 'yml', 'qml'], TEXT = 'txt';    // .txt は、CSV と同じ中身のこともあるので、それだけを渡されたときは、表として開く
const SILENT = /\.(xml|qmd|qpj|ovr|idx|fix|csvt)$|^\./i;       // ほかの GIS が作る付属ファイル。読まないが、注意も出さない
const FOLDER_DEPTH = 6;
/** 想定外の失敗のときの理由（ほとんどは、ファイルの中身が原因） */
export const UNREADABLE = 'ファイルの中身を読み取れません。壊れているか、対応していない形式の可能性があります。';

/** 拡張子（小文字。点は付けない） */
export const extension = (name) => name.slice(name.lastIndexOf('.') + 1).toLowerCase();
export const baseName = (name) => name.replace(/\.[^.]+$/, '');
/** 比べるための名前（大文字・小文字と、Mac での濁点の持ち方の違いを、区別しない） */
const plainName = (name) => name.normalize('NFC').toLowerCase();
/** ファイルの種類：'dem'（.tif。写真のこともある）'shp' 'geojson' 'kml'（.kmz も）'csv'（.tsv も）'zip' 'project'。単独では開けないものは undefined */
export const mainKind = (name) => MAIN[extension(name)];
const isCompanion = (name) => extension(name) in COMPANION;
export const isStyle = (name) => STYLES.includes(`.${extension(name)}`);
const RASTER_FILES = ['.tif', '.tiff', '.tfw', '.tifw', '.tiffw', '.wld'], SHAPE_FILES = ['.shp', '.shx', '.dbf', '.prj', '.cpg', '.zip', '.geojson', '.json', '.kml', '.kmz'], DATA_FILES = [...Object.keys(MAIN), ...Object.keys(COMPANION)].map((ext) => `.${ext}`).filter((ext) => ext !== '.ygis');
/** 選択画面に出すファイル：[説明, 拡張子] */
const PICK = {
  data: ['ラスタ・シェイプファイル・GeoJSON・KML・CSV', DATA_FILES],
  vector: ['シェイプファイル・GeoJSON・KML・CSV', DATA_FILES.filter((ext) => !RASTER_FILES.includes(ext))],
  csv: ['CSV・TSV（文字の表）', ['.csv', '.tsv', `.${TEXT}`]],
  raster: ['DEM・DSM・DCM・空中写真（.tif）', [...RASTER_FILES, '.prj', '.zip', ...STYLES]],
  heights: ['DSM・DEM（.tif）', [...RASTER_FILES, '.prj', '.zip']],
  rasters: ['ラスタ（.tif）', [...RASTER_FILES, '.prj', '.zip']],
  shapes: ['シェイプファイル・GeoJSON・KML', SHAPE_FILES],
  areas: ['シェイプファイル・GeoJSON・KML（面）', SHAPE_FILES],
  tables: ['CSV・TSV・テキスト・.dbf（表）', ['.csv', '.tsv', `.${TEXT}`, '.dbf']],
  style: ['スタイルファイル（.yml・.qml）', STYLES],
  project: ['YGIS プロジェクト', ['.ygis']],
};

/** ファイルの選択画面を開く → entry の一覧（取り消したときは空）。what：上の PICK の名前、near：このファイル（参照）の入っているフォルダを、最初に開く */
export async function pickFiles(what = 'data', near = null) {
  const [description, extensions] = PICK[what], multiple = !['project', 'style'].includes(what);
  if (!window.showOpenFilePicker) return pickWithInput({ accept: extensions.join(','), multiple });
  const handles = await window.showOpenFilePicker({
    id: 'ygis-data', multiple, types: [{ description, accept: { 'application/octet-stream': extensions } }], ...(near && { startIn: near }),
  }).catch(unlessCancelled);
  return Promise.all((handles ?? []).map(async (handle) => ({ file: await handle.getFile(), handle })));
}

/** フォルダの選択画面を開き、名前が names にあるファイルを探す → entry の一覧（取り消したときは null）。onFolder(フォルダ)：選ばれたとき */
export async function pickFromFolder(names, onFolder) {
  const wanted = new Set(names.map(plainName));
  const isWanted = (name) => wanted.has(plainName(name));
  if (!window.showDirectoryPicker) {
    const entries = await pickWithInput({ webkitdirectory: true });
    return entries.length ? entries.filter(({ file }) => isWanted(file.name)) : null;
  }
  const folder = await window.showDirectoryPicker({ id: 'ygis-data' }).catch(unlessCancelled);
  if (!folder) return null;
  onFolder(folder);
  return filesIn(folder, isWanted);
}

/** entry が .shp や .tif で、同じ名前の付属ファイル（.dbf・.shx・.prj や .tfw）が、entries の中にそろっていないか */
export function isLonely({ file }, entries) {
  const kind = mainKind(file.name), base = plainName(baseName(file.name));
  const found = new Set(entries.filter((e) => plainName(baseName(e.file.name)) === base).map((e) => COMPANION[extension(e.file.name)]));
  const needed = { shp: ['dbf', 'shx', 'prj'], dem: ['world', 'prj'] }[kind] ?? [];
  return !needed.every((part) => found.has(part));
}

/** folder の中（この階層だけ）にある、name と同じ名前の付属ファイル → entry の一覧 */
export async function companionsIn(folder, name) {
  const base = plainName(baseName(name)), found = [];
  for await (const handle of folder.values()) {
    if (handle.kind === 'file' && isCompanion(handle.name) && plainName(baseName(handle.name)) === base) found.push({ handle, file: await handle.getFile() });
  }
  return found;
}

/** 参照を受け取れないブラウザ（Safari・Firefox）用の選択画面 */
function pickWithInput(options) {
  return new Promise((resolve) => {
    const input = Object.assign(document.createElement('input'), { type: 'file', multiple: true, ...options });
    input.onchange = () => resolve([...input.files].map((file) => ({ file, handle: null })));
    input.oncancel = () => resolve([]);
    input.click();
  });
}

/** フォルダの中（下の階層も含む）のファイル */
async function filesIn(folder, isWanted, depth = 0) {
  const found = [];
  for await (const handle of folder.values()) {
    if (handle.kind === 'file') {
      if (isWanted(handle.name)) found.push({ file: await handle.getFile(), handle });
    } else if (depth < FOLDER_DEPTH) found.push(...await filesIn(handle, isWanted, depth + 1));
  }
  return found;
}

/** ドロップされたもの（ファイル・フォルダ）→ entry の一覧 */
export async function droppedFiles(dataTransfer) {
  const items = [...dataTransfer.items].filter((item) => item.kind === 'file');
  // 参照の受け取りは、ドロップの処理の中ですぐに始める必要がある
  const lists = await Promise.all(items.map(async (item) => {
    const file = item.getAsFile();
    const handle = await item.getAsFileSystemHandle?.().catch(() => null) ?? null;
    if (handle?.kind === 'directory') return (await filesIn(handle, (name) => mainKind(name) || isCompanion(name))).map((entry) => ({ ...entry, inFolder: true }));
    return file ? [{ file, handle }] : [];
  }));
  return lists.flat();
}

/** その本体と一緒に使う付属ファイルか。.shp には、すべて。ラスタには、位置と座標系。ほかの形式には、見た目だけ */
const isPartOf = (kind, name) => isCompanion(name) && (kind === 'shp' || (kind === 'dem' ? RASTER_PARTS.includes(COMPANION[extension(name)]) : isStyle(name)));

/**
 * 受け取ったファイルを仕分ける。同じ名前の .shp・.dbf・.prj などは1組にまとめ、ZIP は中身を取り出す。
 * → { jobs: [{ kind, file, parts, source, name, credit }], projects: [entry], ignored: [名前], strays: [本体のない付属ファイルの名前], tables: [ほかのデータと一緒なので、開かなかった CSV の名前], broken: [[名前, 理由]] }
 * withTexts：.txt も、表として開くか（省略すると、.txt だけを渡されたとき）
 */
export async function sortOut(entries, withTexts = entries.every(({ file }) => extension(file.name) === TEXT || isStyle(file.name))) {
  const result = { jobs: [], projects: [], ignored: [], strays: [], tables: [], broken: [] };
  const gather = (list, zipped) => {
    const used = new Set(), kindOf = (name) => mainKind(name) ?? (withTexts && !zipped && extension(name) === TEXT ? 'csv' : undefined);
    // ZIP やフォルダの中で、ほかのデータと一緒に入っている CSV は、点のデータではなく台帳や説明のことが多い
    const isSpare = ({ file, inFolder }) => (zipped || inFolder) && kindOf(file.name) === 'csv' && list.some((e) => (zipped || e.inFolder) && MAPS.includes(kindOf(e.file.name)));
    for (const entry of list) {
      const { file } = entry, kind = kindOf(file.name);
      if (kind !== 'csv' && !MAPS.includes(kind)) continue;
      if (isSpare(entry)) { result.tables.push(file.name); continue; }
      const base = plainName(baseName(file.name));
      const friends = list.filter((e) => isPartOf(kind, e.file.name) && plainName(baseName(e.file.name)) === base);
      friends.forEach((e) => used.add(e));
      const files = (zipped ? [zipped] : [entry, ...friends.filter((e) => !isStyle(e.file.name))]).map(({ file: f, handle, ref }) => ({ name: f.name, size: f.size, lastModified: f.lastModified, handle, ref }));
      result.jobs.push({
        kind, file, name: entry.name, credit: entry.credit,
        parts: Object.fromEntries(friends.map((e) => [COMPANION[extension(e.file.name)], e.file])),
        source: { files, ...(zipped && { entry: file.name }), ...(entry.url && { url: entry.url }) },
      });
    }
    for (const entry of list) {
      const { name } = entry.file, kind = kindOf(name);
      if (isCompanion(name)) { if (!used.has(entry)) result.strays.push(name); }
      else if (kind === 'project' && !zipped) result.projects.push(entry);
      else if (!kind && !SILENT.test(name)) result.ignored.push(name);
    }
  };
  gather(entries);
  for (const entry of entries.filter(({ file }) => mainKind(file.name) === 'zip')) {
    try {
      const before = result.jobs.length;
      gather((await unzip(entry.file)).map((file) => ({ file, handle: null })), entry);
      if (result.jobs.length === before) result.broken.push([entry.file.name, 'ZIP の中に、読み込めるファイル（.shp・.geojson・.kml・.csv・.tif）がありません。']);
    } catch (error) {
      result.broken.push([entry.file.name, explain(error, UNREADABLE)]);
    }
  }
  return result;
}

/**
 * 仕分けた1組を読み込んで、レイヤの一覧にする（GeoJSON と KML は、点・線・面が混ざっていると複数になる）。CSV の job には、読み方の設定 table（X と Y が空なら、座標のない表にする）と、座標系 epsg も要る。
 * onProgress(文, 0〜1)、signal：中止の合図、maxSize：グラフィック機能が扱える1辺のセル数、asHeight：ラスタを、写真ではなく高さとして読むか（省略すると、名前や中身から見分ける）
 */
export async function loadJob(job, options) {
  const layers = await { dem: loadRaster, shp: loadShp, geojson: loadGeoJson, kml: loadKml, csv: loadCsv }[job.kind](job, options);
  for (const layer of layers) {
    if (job.name) layer.name = job.name;
    if (job.credit) layer.credit = job.credit;
  }
  return layers;
}

/** 高さのラスタか、写真。エラーには、noPlace（位置の情報がどこにもない）・needsWarp（投影変換をすれば使える）の印が付くことがある */
async function loadRaster({ file, parts, source }, { maxSize, asHeight, ...progress }) {
  const name = baseName(file.name), origin = await originOf({ file, parts }), worker = new Worker(new URL('./raster-worker.js', import.meta.url), { type: 'module' });
  const { dem, photo } = await ask(worker, { ...origin, asHeight: asHeight ?? !!kindByName(name), maxSize }, progress);
  return [photo ? new PhotoLayer(name, photo, source, origin) : new DemLayer(name, dem, source, origin)];
}

/** ラスタを読むのに要る、ファイルの中身 { file, world, prj（どちらも文字） } */
export async function originOf({ file, parts }) {
  const [world, prj] = await Promise.all([parts.world?.text(), parts.prj?.text()]);
  return { file, world, prj };
}

/** 座標系の判別結果 → EPSG コード（分からなければ null。対応していない座標系はエラー） */
function supported(found) {
  if (found.other) throw new Problem(refusal(found, 'QGIS などで、平面直角座標系か WGS84 に変換してください。'));
  return found.epsg ?? null;
}

/** .dbf の行を、図形の数 count に合わせる（足りない行は、空欄にする。削除の印が付いた行は null） */
const rowsFor = ({ fields, records }, count) => Array.from({ length: count }, (_, i) => (records[i] === undefined ? fields.map(() => null) : records[i]));

/** 属性を、別の文字コードで読み直す関数を作る：(文字コード。'' なら自動判別) → { fields, rows（地物と同じ並び）, encoding, record（レイヤの source に記録する、読み方の設定） } */
const dbfDecoder = ({ dbf, cpg }, count) => async (encoding) => {
  const table = readDbf(await dbf.arrayBuffer(), await cpg?.text(), encoding);
  return { ...table, rows: rowsFor(table, count).filter(Boolean), record: { encoding: encoding || undefined } };
};
/** CSV のもの。table・epsg：読み込んだときの、読み方の設定と座標系 */
const csvDecoder = (file, table, epsg) => async (encoding, progress) => {
  const bytes = new Uint8Array(await file.arrayBuffer()), [before, now] = [table, { ...table, encoding }].map((each) => headOf(bytes, each).names), renamed = (name) => now[before.indexOf(name)] ?? '';
  const next = { ...table, encoding, x: renamed(table.x), y: renamed(table.y), z: renamed(table.z) }, { fields, rows, features } = await (table.x ? readCsv(bytes, next, epsg, progress) : readTable(bytes, progress, next));
  return { fields, rows: rows ?? features.map(({ values }) => values), encoding, record: { table: next } };
};

/** .shp があれば読める。属性（.dbf）がないときは、番号のフィールド id を付ける。encoding：選ばれていた文字コード（省略すると、自動で見分ける） */
async function loadShp({ file, parts, source, encoding: chosen }, { onProgress }) {
  onProgress('図形と属性を読み込んでいます', 0.3);
  const epsg = supported(detectFromText(await parts.prj?.text()));
  const { geometry, shapes, extra, isBroken } = readShp(await file.arrayBuffer());
  const table = parts.dbf && readDbf(await parts.dbf.arrayBuffer(), await parts.cpg?.text(), chosen);
  const { fields, records, encoding } = table || { fields: [{ name: 'id', type: 'N', length: 10, decimals: 0 }], records: shapes.map((_, i) => [i + 1]), encoding: null };
  const damage = isBroken ? 'ファイル（.shp）が壊れているため、読み取れた図形だけを表示しています。'
    : table === null ? '属性（.dbf）が壊れているため、図形だけを表示しています。'
      : records.length !== shapes.length ? `図形（${num(shapes.length)} 件）と属性（${num(records.length)} 件）の数が合いません。` : '';
  const rows = rowsFor({ fields, records }, shapes.length), features = shapes.map((shape, i) => ({ shape, values: rows[i] })).filter(({ values }) => values);            // 削除の印が付いた行は除く
  return [new VectorLayer(baseName(file.name), new FeatureSet({ geometry, fields, features, extra, encoding, damage }, epsg, { ...source, ...(chosen && { encoding }) }, table ? dbfDecoder(parts, shapes.length) : null))];
}

async function loadGeoJson({ file, source }, { onProgress }) {
  onProgress('図形と属性を読み込んでいます', 0.3);
  const { crs, sets, skipped } = readGeoJson(decodeText(new Uint8Array(await file.arrayBuffer())));
  if (!sets.length) throw new Problem('点・線・面が1つもありません。');
  return layersOf(file, sets, { damage: skipped ? `図形を読み取れない地物が ${num(skipped)} 件あり、除いています。` : '' }, supported(crs), source);
}

/** 点・線・面の種類ごとに、1つのレイヤにする（あとのものほど上に重なるので、面・線・点の順）。common：どのレイヤにも付ける説明（FeatureSet の damage・notes） */
function layersOf(file, sets, common, epsg, source) {
  const mixed = sets.length > 1, order = ['polygon', 'line', 'point'];
  return sets.toSorted((a, b) => order.indexOf(a.geometry) - order.indexOf(b.geometry)).map((set) => new VectorLayer(baseName(file.name) + (mixed ? `（${GEOMETRY_NAMES[set.geometry]}）` : ''), new FeatureSet({ ...set, ...common, mixed }, epsg, source)));
}

async function loadKml({ file, source }, progress) {
  const { sets, notes, damage } = await readKml(file, progress), layers = layersOf(file, sets, { notes, damage }, 4326, source);
  for (const layer of layers) if (layer.geometry === 'point') layer.style.heightField = sets.find(({ geometry }) => geometry === 'point').height;
  return layers;
}

async function loadCsv({ file, source, table, epsg }, progress) {
  progress.onProgress('表を読み込んでいます', 0.2);
  const bytes = new Uint8Array(await file.arrayBuffer()), name = baseName(file.name), { encoding } = table, origin = { ...source, table };
  if (!table.x) {
    const { fields, rows } = await readTable(bytes, progress, table);
    return [new TableLayer(name, { fields, features: rows.map((values) => ({ values })), encoding, source: origin, decode: csvDecoder(file, table, epsg) })];
  }
  const { fields, features, note } = await readCsv(bytes, table, epsg, progress);
  const layer = new VectorLayer(name, new FeatureSet({ geometry: 'point', fields, features, encoding, notes: note ? [note] : [] }, epsg, origin, csvDecoder(file, table, epsg)));
  layer.style.heightField = table.z;
  return [layer];
}
