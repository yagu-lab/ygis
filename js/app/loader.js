/** 受け取ったファイルを読み込んで、プロジェクトに加える。元ファイルが見つからなかったレイヤの修復も、同じ道筋で行う */
import { getCrs, isGeographic, isPlane, looksLonLat, transformer, zoneFor } from '../core/crs.js';
import { num } from '../core/format.js';
import { boxesMeet } from '../core/geometry.js';
import { explain, Problem } from '../core/problem.js';
import { plainReading, usableTable } from '../io/csv.js';
import { folders } from '../io/folders.js';
import { isStyle, loadJob, pickFiles, sortOut, UNREADABLE } from '../io/open-files.js';
import { applySaved } from '../io/project-file.js';
import { readTableFile } from '../io/table-file.js';
import { DBF_ENCODINGS } from '../io/text.js';
import { kindByName, RASTER_KINDS } from '../layers/dem-layer.js';
import { hasRows } from '../layers/layer-node.js';
import { TileLayer } from '../layers/tile-layer.js';
import { GEOMETRY_NAMES, VectorLayer } from '../layers/vector-layer.js';
import { lookInto } from '../processing/raster-job.js';
import { askCrs, lastCrs } from '../ui/dialogs.js';
import { notify } from '../ui/messages.js';
import { askTable } from '../ui/table-dialog.js';
import { offerFolder } from './companions.js';
import { announce, newsOf, overlapNote } from './load-news.js';
import { kindByValues } from './raster-kind.js';
import { applyLook, findLook } from './style-files.js';

const FAR = 1e5;                  // ほかのレイヤからこれ以上離れていたら、座標系の間違いを疑って知らせる m

const gapBetween = (a, b) => Math.hypot(Math.max(a[0] - b[2], 0, b[0] - a[2]), Math.max(a[1] - b[3], 0, b[1] - a[3]));
const WARP = '「ラスタ投影変換」で、平面直角座標系に変換してください。';
/** 失敗の理由。投影変換をすれば使えるものには、その案内を添える */
const reasonOf = (error) => explain(error, UNREADABLE) + (error.needsWarp ? WARP : '');
/** 見つからなかったレイヤの記録 saved に、使える種類のファイルか */
const fits = (job, saved) => (job.kind === 'dem') === ['dem', 'photo'].includes(saved.type) && (job.kind === 'csv' ? saved.type === 'table' || saved.geometry === 'point' : saved.type !== 'table');
/** 地面の上に重ねて見るラスタ（DCM・DSM・その他）か */
const isOverlay = (layer) => layer.type === 'dem' && layer.kind !== 'dem';
/** 測地系が、地図と違うときの説明（同じなら空） */
function datumNote({ name, epsg }, { datum }) {
  const own = getCrs(epsg).datum;
  return own !== datum && own.startsWith('JGD') ? `「${name}」は ${own}、地図は ${datum} です。測地系の違いで、数 cm〜数 m ずれることがあります` : '';
}
/** 見つからなかったレイヤの組を、読み方が同じものごとに分ける（1つのファイルを、違う読み方で2度加えることがある：CSV は座標の列など、ラスタは数値か写真か、シェイプファイルは文字コード） */
function byReading(task) {
  const { job, targets = [] } = task, groups = new Map(), isTable = job.kind === 'csv';
  if (!targets.length) return [{ ...task }];
  for (const target of targets) {
    const { type, source, epsg } = target.saved, table = isTable && (type === 'table' || getCrs(epsg)) ? usableTable(source.table) : null, encoding = job.kind === 'shp' && DBF_ENCODINGS.find((id) => id === source.encoding), key = JSON.stringify([type, table, isTable && epsg, encoding]);
    if (!groups.has(key)) groups.set(key, { ...task, targets: [], job: { ...job, ...(table && { table, epsg }), ...(encoding && { encoding }) } });
    groups.get(key).targets.push(target);
  }
  return [...groups.values()];
}
/** DEM を先に読むための順番（ラスタの種類を、DEM と見比べて判断するため） */
const orderOf = (job) => (job.kind !== 'dem' ? 2 : (kindByName(job.name ?? job.file.name) ?? 'dem') === 'dem' ? 0 : 1);
/** .shp だけで、属性（.dbf）か座標系（.prj）のファイルが足りないか（ZIP の中のものは除く） */
const isAlone = ({ kind, parts, source }) => kind === 'shp' && !source.entry && (!parts.dbf || !parts.prj);
/** フォルダを登録してもらえば、付属のファイルをそろえられるか */
const canAsk = (job) => folders.canPick && !!job.source.files[0].handle;

export class Loader {
  openProject = null;            // .ygis を開く処理（main.js でつなぐ）
  openWarp = null;               // ラスタを入れた状態で「ラスタ投影変換」を開く処理（main.js でつなぐ。sortOut の仕分けの組の一覧を渡す）
  #running = null;               // 読み込み中の中止の合図（AbortController）

  constructor(project, view, status) {
    Object.assign(this, { project, view, status });
  }

  abort() { this.#running?.abort(new DOMException('中止しました', 'AbortError')); }

  get isBusy() { return !!this.#running; }

  /** 読み込み中の表示を始める → 中止の合図 */
  begin() {
    document.body.classList.add('loading');
    this.#running = new AbortController();
    return this.#running.signal;
  }

  finish({ aborted }) {
    if (aborted) notify('info', '読み込みを中止しました');
    this.#running = null;
    document.body.classList.remove('loading');
    this.status.setProgress(null);
  }

  /**
   * ファイルを開く → 加えたレイヤの一覧。
   * .ygis があればプロジェクトとして開き、見つからなかったレイヤと同じ名前のファイルなら、そのレイヤを直す。
   * .shp や .tif だけが渡されたときは、分かるフォルダの中なら、付属のファイル（.dbf・.shx・.prj・.tfw）も自動でそろえる。
   * 分からないフォルダなら、フォルダを登録するかを、1度だけ尋ねる（.shp は読み込む前に。.tif は、位置が分からなかったときだけ）。place：入れる場所 { parent, index }、kind：ラスタの種類（省略すると、名前や値から見分ける）、quiet：読み込めたことを知らせないか、asCsv：.txt も CSV として開き、読み方をいつも尋ねるか（省略すると、.txt だけを渡されたときに開き、座標のあるものだけ尋ねる）
   */
  async open(given, options = {}) {
    const { place = null, kind, quiet = false, asCsv = false } = options;
    const { entries, known, waiting } = await folders.complete(given);
    if (!entries.length) return [];
    if (this.isBusy) {
      notify('warning', '読み込み中です', '終わってから、もう一度開いてください。');
      return [];
    }
    const { jobs, projects, ignored, strays, tables, broken } = await sortOut(entries, asCsv || undefined);
    if (projects.length) {
      await this.openProject(projects[0], entries.filter((entry) => !projects.includes(entry)));
      return [];
    }
    const lonely = jobs.filter((job) => isAlone(job) && !known.has(job.file) && canAsk(job) && !this.#missingFor(job).length), answer = lonely.length ? await offerFolder(lonely, waiting) : false;
    if (answer) return this.open(given, options);                                         // 登録したフォルダから、付属のファイルをそろえて、開き直す
    const wanted = answer === null ? jobs.filter((job) => !lonely.includes(job)) : jobs;
    const asides = [
      ignored.length && `読み込めない形式：${ignored.join('、')}（対応形式：.tif・.shp・.zip・.geojson・.kml・.kmz・.csv・.ygis）`,
      tables.length && `CSV は加えていません：${tables.join('、')}（使うときは、CSV だけを開いてください）`,
    ].filter(Boolean);
    if (strays.length && !jobs.length) {
      notify('warning', `${strays[0]} だけでは開けません`, isStyle(strays[0]) ? 'レイヤを選んで、「プロパティ」の「スタイルを読み込む」から読み込んでください。' : '同じ名前の .shp（または .tif）と一緒に選んでください。');
    }
    const tasks = wanted.sort((a, b) => orderOf(a) - orderOf(b)).map((job) => ({ job, targets: this.#missingFor(job), place, kind, asks: asCsv, known: known.has(job.file) }));
    const { added, repaired, lost } = await this.run(tasks, { quiet, failures: broken, asides });
    this.reportRepair(repaired);
    if (lost.length && await offerFolder(lost, waiting)) added.push(...await this.open(lost.map(({ file, source }) => ({ file, handle: source.files[0].handle })), options));
    return added.filter((layer) => this.project.layers.includes(layer));
  }

  /** ファイルの中に、見つからなかったレイヤのものがあれば直す → 直した数 */
  async repair(entries) {
    const { jobs } = await sortOut(entries, true);
    const { repaired } = await this.run(jobs.map((job) => ({ job, targets: this.#missingFor(job) })).filter(({ targets }) => targets.length));
    return repaired;
  }

  /** 名前の違うファイルでも、選ばれたものでレイヤを直す（同じデータを使う複製も、一緒に直る） */
  async repairWith(target, entries) {
    if (!entries.length) return;
    const { jobs } = await sortOut(entries), job = jobs.find((j) => fits(j, target.saved)), { data, type } = target.saved;
    if (!job) {
      notify('warning', 'このレイヤには使えないファイルです', { dem: 'ラスタ（.tif）を選んでください。', photo: '写真・図面の画像（.tif）を選んでください。' }[type] ?? 'シェイプファイル（.shp 一式・.zip）・GeoJSON・KML・CSV のどれかを選んでください。');
      return;
    }
    const twins = this.project.layers.filter((l) => l.type === 'missing' && l !== target && data !== undefined && l.saved.data === data);
    const { repaired } = await this.run([{ job, targets: [target, ...twins] }]);
    if (repaired) this.reportRepair(repaired); else notify('error', '修復できませんでした', target.reason);
  }

  reportRepair(count) {
    if (count) notify('success', `${count} 件のレイヤを修復しました`, 'プロジェクトを保存すると、新しい場所を記録します。');
  }

  #missingFor(job) {
    return this.project.layers.filter(({ type, saved }) => type === 'missing' && fits(job, saved)
      && saved.source.files[0]?.name.toLowerCase() === job.source.files[0].name.toLowerCase() && saved.source.entry === job.source.entry);
  }

  /**
   * 仕分け済みの組を順に読み込む。tasks = [{ job, targets（見つからなかったレイヤ。あれば、その場所に入れる）, place（新しく加える場所）, kind（ラスタの種類が分かっているとき）,
   *   known（同じフォルダの中は、もう確かめたか）, asHeight（写真ではなく、数値のデータとして読むか）, asks（CSV の読み方を、いつも尋ねるか） }]。
   * quiet：読み込めたことを知らせないか、failures・asides：いっしょに知らせる、読み込めなかったものと、開かなかったものの説明（load-news.js の announce）
   * CSV の組は、読み方の設定（見つからなかったレイヤなら .ygis の記録、座標のない表なら見当、ほかは画面で尋ねる）を決めてから読む。
   * → { added：加えたレイヤ, repaired：直した数, lost：位置が分からず、加えなかったラスタの組（フォルダを登録すれば、付属のファイルがそろうかもしれないもの） }
   */
  async run(given, { quiet = false, failures = [], asides = [] } = {}) {
    const { project, view, status } = this, added = [], lost = [], misfits = [], news = [], damaged = [];
    let repaired = 0;
    if (!given.length) {
      announce(news, { failures, asides });
      return { added, repaired, lost };
    }
    const signal = this.begin(), tasks = await this.#readyTables(given, failures);
    for (const [index, { job, targets = [], place, kind, known, asHeight }] of tasks.entries()) {
      const { name } = job.file, prefix = tasks.length > 1 ? `（${index + 1}/${tasks.length}）` : '';
      const onProgress = (text, ratio) => status.setProgress({ text: `${prefix}${name}：${text}`, ratio });
      const failed = (error, target) => {
        const stopped = error.name === 'AbortError';
        if (error.noPlace && !target && !known && canAsk(job)) { lost.push(job); return; }
        if (error.needsWarp && !target) { misfits.push({ job, reason: explain(error) }); return; }
        const reason = stopped ? '読み込みを中止しました' : reasonOf(error);
        if (target) project.setDisplay(target, { reason });
        if (!stopped && !target) failures.push([name, reason]);
      };
      try {
        signal.throwIfAborted();
        const options = { signal, maxSize: view.maxTextureSize, onProgress, asHeight: asHeight || !!kind || (targets.length ? targets[0].saved.type === 'dem' : undefined) };
        const layers = await loadJob(job, options), filled = new Map();
        for (const target of targets) {
          try {
            const { damage } = this.#fill(target, layers, filled).data;
            repaired++;
            if (damage) damaged.push(`${target.name}：${damage}`);
          } catch (error) { failed(error, target); }
        }
        if (targets.length) continue;
        const found = await findLook(job, known);
        for (const layer of layers) {
          const item = await this.#add(layer, job, { place, kind, found });
          if (!item) continue;
          added.push(layer);
          news.push(item);
        }
      } catch (error) {
        if (targets.length) targets.forEach((target) => failed(error, target)); else failed(error);
      }
    }
    this.finish(signal);
    this.showFirst(added);
    announce(quiet ? [] : news, { failures, damaged, asides, way: this.wayTo(added) });
    if (misfits.length) this.#offerWarp(misfits);
    return { added, repaired, lost };
  }

  /** 座標系が合わず、重ねられなかったラスタ：投影変換の道具を、ファイルを入れた状態で開けるようにする */
  #offerWarp(misfits) {
    const title = misfits.length > 1 ? `${misfits.length} 枚のラスタは` : `${misfits[0].job.file.name} は`;
    notify('warning', `${title}、そのままでは重ねられません`, [...new Set(misfits.map(({ reason }) => reason)), '「ラスタ投影変換」で、地図に重ねられる座標系の、新しいファイルを作れます。'], [['ラスタ投影変換…', () => this.openWarp(misfits.map(({ job }) => job))]]);
  }

  /** CSV の組に、読み方の設定を付ける（.ygis に記録がなく、座標のありそうなものは、画面で尋ねる）→ 読み込む組。やめたら、その CSV と残りの CSV は除く。読めなかったものは failures に足す */
  async #readyTables(given, failures) {
    const { project } = this, tasks = given.flatMap(byReading), isUnready = ({ job }) => job.kind === 'csv' && !job.table;
    for (const task of tasks.filter((each) => isUnready(each) && !each.asks)) {
      const bytes = await task.job.file.arrayBuffer().catch(() => null), table = bytes && plainReading(new Uint8Array(bytes), { plane: project.epsg ?? lastCrs(), near: null });
      if (table) task.job = { ...task.job, table };
    }
    const waiting = tasks.filter(isUnready);
    for (const [i, task] of waiting.entries()) {
      const { job, targets = [] } = task;
      try {
        const answer = await askTable(job, { mark: waiting.length > 1 ? `（${i + 1}/${waiting.length}）` : '', epsg: project.epsg, extent: project.extent() });
        if (!answer) break;
        task.job = { ...answer.job, table: answer.table, epsg: answer.epsg };
      } catch (error) {
        const reason = explain(error, UNREADABLE);
        if (targets.length) targets.forEach((target) => project.setDisplay(target, { reason })); else failures.push([job.file.name, reason]);
      }
    }
    return tasks.filter((task) => !isUnready(task));
  }

  /** 見つからなかったレイヤを、読み込んだものに入れ替える → 入れたレイヤ。filled：データの番号 → 入れ終えたレイヤ（複製は、同じデータを共有する） */
  #fill(target, layers, filled) {
    const { project } = this, { saved } = target;
    const loaded = layers.find((l) => l.type === saved.type && l.geometry === saved.geometry);
    if (!loaded) throw new Problem({ dem: '数値のラスタではなく、写真・図面の画像です。', photo: '写真・図面の画像ではなく、数値のラスタです。', table: '座標のない表ではありません。' }[saved.type] ?? `${GEOMETRY_NAMES[saved.geometry]}のデータがありません。`);
    const twin = saved.data !== undefined && filled.get(saved.data);
    let layer = loaded;
    if (twin) layer = twin.duplicate();
    else if ([...filled.values()].includes(loaded)) layer = loaded.type === 'vector' ? new VectorLayer(loaded.name, loaded.data.copy()) : loaded.duplicate();
    if (saved.epsg) layer.epsg ??= saved.epsg;
    if (layer.isRaster && getCrs(layer.epsg).zone !== project.crs.zone) throw new Problem('座標系が、このプロジェクトと違います。');
    this.checkPlace(layer);
    applySaved(layer, { ...saved, uid: target.uid, name: target.name, visible: target.visible, opacity: target.opacity });
    project.replace(target, layer);
    filled.set(saved.data ?? Symbol('番号なし'), layer);
    return layer;
  }

  /**
   * 解析・変換のツールの入力にするファイルを選んで、読み込む。レイヤには加えない → レイヤの一覧（選ばなかったら空）
   * what：'heights'（標高のラスタ）・'rasters'（写真も含むラスタ。値はまだ読まず、大きさ・位置・座標系だけを調べた RasterFile にする）・'areas'（面）・'shapes'（点・線・面）・'tables'（表。いつも1つだけ）、
   * progress = { onProgress(文字, 0〜1), signal }、one：1枚だけか、mixed：座標系の違うものが混ざっていてもよいか
   */
  async readAside(what, progress, { one = false, mixed = false } = {}) {
    if (what === 'tables') {
      const picked = await pickFiles(what);
      if (picked.length > 1) throw new Problem(`1つだけ選んでください（${picked.length} つあります）。`);
      return Promise.all(picked.map((entry) => readTableFile(entry, progress)));
    }
    const { entries } = await folders.complete(await pickFiles(what)), { jobs, broken } = await sortOut(entries), isRaster = ['heights', 'rasters'].includes(what), wanted = jobs.filter(({ kind }) => (kind === 'dem') === isRaster && kind !== 'csv');
    if (!entries.length) return [];
    if (one && wanted.length > 1) throw new Problem(`1枚だけ選んでください（${wanted.length} 枚あります）。`);
    const layers = wanted.length ? await (what === 'rasters' ? lookInto(wanted, progress) : this.#loadAside(wanted, what, progress)) : [];
    if (!layers.length) throw new Problem(broken.length ? broken[0].join('：') : isRaster ? 'ラスタ（.tif）を選んでください。' : what === 'areas' ? 'ポリゴン（面）がありません。' : '点・線・面のデータがありません。');
    if (!mixed && layers.some(({ epsg }) => epsg !== layers[0].epsg)) throw new Problem('座標系の違うファイルは、いっしょに使えません。');
    return layers;
  }

  async #loadAside(jobs, what, progress) {
    const layers = [];
    for (const job of jobs) {
      const loaded = await loadJob(job, { ...progress, maxSize: this.view.maxTextureSize, asHeight: true }).catch((error) => { throw error.name === 'AbortError' ? error : new Problem(`${job.file.name}：${reasonOf(error)}`); });
      layers.push(...loaded.filter((layer) => what === 'heights' || (layer.features.length && (what === 'shapes' || layer.geometry === 'polygon'))));
    }
    return layers;
  }

  /** 新しいレイヤを加える → お知らせの内容（座標系が選ばれず、加えなかったときは null）。kind：分かっている、ラスタの種類、found：同じ名前のスタイルファイル（style-files.js の findLook） */
  async #add(layer, job, { place, kind: given, found }) {
    const { project } = this, { isRaster } = layer, spot = place ?? { index: this.#placeOf(layer) };
    if (layer.type === 'table') {
      project.add(layer, spot);
      return newsOf(layer, this, job);
    }
    if (!layer.epsg && !isRaster) {          // 座標系の情報（.prj）がないとき：値が緯度・経度らしければそれ、そうでなければ地図と同じとみなす
      layer.epsg = looksLonLat(layer.sourceExtent) ? 4326 : project.epsg;
      layer.data.crsAssumed = !!layer.epsg;
    }
    if (!layer.epsg) {
      layer.epsg = await askCrs({
        title: '座標系を選んでください', geographic: !isRaster, epsg: project.epsg,
        text: `「${job.file.name}」には、座標系の情報${job.kind === 'shp' ? '（.prj）' : ''}がありません。`,
      });
    }
    if (!layer.epsg) return null;
    this.checkPlace(layer);
    if (!await this.#prepareCrs(layer)) return null;
    const cautions = [datumNote(layer, project.crs), this.#farNote(layer)].filter(Boolean);
    if (layer.type === 'dem') {
      const kind = given ?? found?.look?.kind ?? kindByName(layer.name) ?? kindByValues(layer, project);
      if (kind !== 'dem') layer.setKind(kind);
    }
    const { notes, isWarning } = applyLook(layer, found);
    project.add(layer, spot);
    const item = newsOf(layer, this, job, isAlone(job));
    return { ...item, notes: [...item.notes, ...cautions, ...notes], isWarning: item.isWarning || isWarning || cautions.length > 0 };
  }

  /** ラスタの種類を変える（右クリックや「プロパティ」の「種類」） */
  setKind(layer, kind) {
    this.project.setKind(layer, kind);
    const text = kind === 'dem' ? overlapNote(layer, this.project) : '';
    if (text) notify('info', `種類を ${RASTER_KINDS[kind]} にしました`, text);
  }

  /**
   * 新しいレイヤを入れる位置。点・線・面と表は一番上、写真・背景図・DEM 以外のラスタは、点・線・面のすぐ下。
   * DEM は、ほかのラスタや写真を隠さないよう、さらにその下
   */
  #placeOf(layer) {
    if (hasRows(layer)) return 0;
    const { children } = this.project.root, inside = (node) => (node.type === 'group' ? node.layers : [node]);
    const under = children.findIndex((node) => !inside(node).every((l) => hasRows(l) || l.type === 'flow')), top = under < 0 ? children.length : under;
    return layer.type === 'dem' && !isOverlay(layer) ? Math.max(top, children.findLastIndex((node) => inside(node).some((l) => isOverlay(l) || l.type === 'photo')) + 1) : top;
  }

  /** 緯度・経度のはずなのに、値が大きすぎるファイルを見分ける */
  checkPlace(layer) {
    const box = layer.type === 'vector' && isGeographic(layer.epsg) && layer.sourceExtent;
    if (box && Math.max(...box.map(Math.abs)) > 180) throw new Problem('緯度・経度の座標系なのに、座標の値が大きすぎます。元のソフトで座標系を確認してください。');
  }

  /** 地図の座標系を決める・確かめる → 続けてよいか */
  async #prepareCrs(layer) {
    const { project } = this, own = getCrs(layer.epsg), { crs } = project;
    if (layer.isRaster) {
      if (crs && crs.zone !== own.zone && project.hasRaster) {
        throw Object.assign(new Problem(`第${own.zone}系のラスタです（地図は第${crs.zone}系）。`), { needsWarp: true });
      }
      if (!project.hasRaster) this.#fitCrs(layer.epsg);
    } else if (isPlane(layer.epsg)) {
      if (!project.extent()) project.setCrs(layer.epsg);
    } else if (!crs) {
      if (!await this.chooseZone(layer.sourceExtent ? zoneFor(layer.sourceExtent, layer.epsg) : undefined)) return false;
    }
    return true;
  }

  /** 地図の座標系を、加えるラスタに合わせる。見ている場所と縮尺は、変えない */
  #fitCrs(epsg) {
    const { project, view } = this, before = project.epsg, state = project.extent() && view.getState();
    project.setCrs(epsg);
    if (!state || before === epsg) return;
    const [e, n] = transformer(before, epsg)([state.target.e, state.target.n]);
    view.setState({ ...state, target: { ...state.target, e, n } });
  }

  /** 地図の座標系を選んでもらう → 選ばれたか。epsg：最初に選んでおくもの */
  async chooseZone(epsg) {
    const chosen = await askCrs({ title: '地図の座標系を選んでください', epsg });
    if (chosen) this.project.setCrs(chosen);
    return !!chosen;
  }

  /** ほかのレイヤから遠く離れているときの説明（系番号の選び間違いなどを疑ってもらう。加える前に呼ぶ。離れていなければ空） */
  #farNote(layer) {
    const all = this.project.extent();
    if (!all || !(layer.extent ?? layer.sourceExtent)) return '';
    if (layer.type === 'vector') layer.data.projectTo(this.project.epsg);
    const gap = gapBetween(layer.extent, all);
    return gap > FAR ? `「${layer.name}」は、ほかのレイヤから約 ${num(gap / 1000)} km 離れています。座標系（系番号）を確認してください` : '';
  }

  /** 加えたレイヤを、別の読み方で読み直して、入れ替える（写真として加えたものを数値のラスタに、表として加えたものを点に）。task：run に渡す組 */
  async reread(layer, task) {
    const { project } = this, { parent } = layer;
    if (this.isBusy || !project.layers.includes(layer)) return;
    const { added } = await this.run([{ ...task, place: { parent, index: parent.children.indexOf(layer) } }]);
    if (added.length) project.remove([layer]);
  }

  /** はじめてのデータなら、全体が見えるように合わせる。もうほかのデータがあるときは、見ている範囲を変えない */
  showFirst(added) {
    const { project, view } = this, placed = project.layers.filter((layer) => layer.extent);
    if (placed.length && placed.every((layer) => added.includes(layer))) view.zoomTo(project.extent(), { animate: false });
  }

  /** 加えたレイヤが、どれも、いまの画面に入っていないとき：そのことの説明と、そこへ移るボタン → { lines, actions }（入っていれば、どちらも空） */
  wayTo(added) {
    const { project, view } = this, placed = added.filter((layer) => layer.extent), seen = view.viewExtent();
    if (!placed.length || !seen || placed.some((layer) => boxesMeet(layer.extent, seen))) return { lines: [], actions: [] };
    return { lines: ['いま表示している範囲の外にあります'], actions: [['データの場所へ移動', () => view.zoomTo(project.extent(placed))]] };
  }

  /** 背景図を加える。place：入れる場所 { parent, index }（省くと、点・線・面のすぐ下） */
  async addTiles(connection, place = null) {
    const { project } = this;
    if (!project.epsg && !await this.chooseZone()) return;
    const layer = new TileLayer(connection);
    project.add(layer, place ?? { index: this.#placeOf(layer) });
    const { layers } = project, at = layers.indexOf(layer), isGround = (l) => l.type === 'dem' && l.shown && !isOverlay(l);
    if (layers.slice(0, at).some((l) => isGround(l) && l.opacity === 1)) {
      notify('info', `「${layer.name}」は DEM の下にあります`, 'DEM の上に動かすと見えます。');
    }
  }
}
