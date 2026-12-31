/** 受け取ったファイルを読み込んで、プロジェクトに加える。元ファイルが見つからなかったレイヤの修復も、同じ道筋で行う */
import { getCrs, isGeographic, isPlane, looksLonLat, zoneFor } from '../core/crs.js';
import { num } from '../core/format.js';
import { boxesMeet } from '../core/geometry.js';
import { explain, Problem } from '../core/problem.js';
import { getSetting } from '../core/settings.js';
import { usableTable } from '../io/csv.js';
import { folders } from '../io/folders.js';
import { isStyle, loadJob, pickFiles, sortOut, UNREADABLE } from '../io/open-files.js';
import { applySaved } from '../io/project-file.js';
import { readTableFile } from '../io/table-file.js';
import { kindByName, RASTER_KINDS } from '../layers/dem-layer.js';
import { TileLayer } from '../layers/tile-layer.js';
import { GEOMETRY_NAMES, VectorLayer } from '../layers/vector-layer.js';
import { lookInto } from '../processing/raster-job.js';
import { askCrs } from '../ui/dialogs.js';
import { notify } from '../ui/messages.js';
import { askTable } from '../ui/table-dialog.js';
import { completeFolder, lookKey } from './companions.js';
import { announce, newsOf, overlapNote } from './load-news.js';
import { kindByValues } from './raster-kind.js';
import { applyLook, findLook } from './style-files.js';

const FAR = 1e5;                  // ほかのレイヤからこれ以上離れていたら、座標系の間違いを疑って知らせる m

const gapBetween = (a, b) => Math.hypot(Math.max(a[0] - b[2], 0, b[0] - a[2]), Math.max(a[1] - b[3], 0, b[1] - a[3]));
const WARP = '「ラスタ投影変換」で、平面直角座標系に変換してください。';
/** 失敗の理由。投影変換をすれば使えるものには、その案内を添える */
const reasonOf = (error) => explain(error, UNREADABLE) + (error.needsWarp ? WARP : '');
/** 見つからなかったレイヤの記録 saved に、使える種類のファイルか */
const fits = (job, saved) => (job.kind === 'dem') === ['dem', 'photo'].includes(saved.type) && (job.kind !== 'csv' || saved.geometry === 'point');
/** 地面の上に重ねて見るラスタ（DCM・DSM・その他）か */
const isOverlay = (layer) => layer.type === 'dem' && layer.kind !== 'dem';
/** 見つからなかったレイヤの組を、読み方が同じものごとに分ける（1つのファイルを、違う読み方で2度加えることがある：CSV は座標の列など、ラスタは数値か写真か） */
function byReading(task) {
  const { job, targets = [] } = task, groups = new Map(), isTable = job.kind === 'csv';
  if (!targets.length) return [{ ...task }];
  for (const target of targets) {
    const { type, source, epsg } = target.saved, table = isTable && getCrs(epsg) ? usableTable(source.table) : null, key = JSON.stringify(isTable ? [table, epsg] : type);
    if (!groups.has(key)) groups.set(key, { ...task, targets: [], job: table ? { ...job, table, epsg } : job });
    groups.get(key).targets.push(target);
  }
  return [...groups.values()];
}
/** DEM を先に読むための順番（ラスタの種類を、DEM と見比べて判断するため） */
const orderOf = (job) => (job.kind !== 'dem' ? 2 : (kindByName(job.name ?? job.file.name) ?? 'dem') === 'dem' ? 0 : 1);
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
   * 分からないフォルダなら、読み込んだあとに、フォルダの登録を案内する。place：入れる場所 { parent, index }、kind：ラスタの種類（省略すると、名前や値から見分ける）、quiet：読み込めたことを知らせないか、withTexts：.txt も CSV として開くか（省略すると、.txt だけを渡されたとき）
   */
  async open(given, { place = null, kind, quiet = false, withTexts } = {}) {
    const { entries, known, waiting } = await folders.complete(given);
    if (!entries.length) return [];
    if (this.isBusy) {
      notify('warning', '読み込み中です', '終わってから、もう一度開いてください。');
      return [];
    }
    const { jobs, projects, ignored, strays, tables, broken } = await sortOut(entries, withTexts);
    if (projects.length) {
      await this.openProject(projects[0], entries.filter((entry) => !projects.includes(entry)));
      return [];
    }
    broken.forEach(([name, reason]) => notify('error', `${name} を読み込めませんでした`, reason));
    if (ignored.length) notify('warning', '読み込めないファイルがありました', `${ignored.join('、')}（対応形式：.tif・.shp・.zip・.geojson・.kml・.kmz・.csv・.ygis）`);
    if (tables.length) notify('info', 'CSV は読み込んでいません', `${tables.join('、')}（点のデータとして使うときは、CSV だけを開いてください）`);
    if (strays.length && !jobs.length) {
      notify('warning', `${strays[0]} だけでは開けません`, isStyle(strays[0]) ? 'レイヤを選んで、「プロパティ」の「スタイルを読み込む」から読み込んでください。' : '同じ名前の .shp（または .tif）と一緒に選んでください。');
    }
    const tasks = jobs.sort((a, b) => orderOf(a) - orderOf(b)).map((job) => ({ job, targets: this.#missingFor(job), place, kind, known: known.has(job.file), folder: waiting.get(job.file) }));
    const { added, repaired, lonely } = await this.run(tasks, { quiet });
    this.reportRepair(repaired);
    if (lonely.length) added.push(...await completeFolder(this, lonely, getSetting('folderGuide', true)));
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
   *   known（同じフォルダの中は、もう確かめたか）, folder（許可すれば、中を確かめられるフォルダ）, asHeight（写真ではなく、数値のデータとして読むか） }]。quiet：読み込めたことを知らせないか
   * CSV の組は、読み方の設定（見つからなかったレイヤなら .ygis の記録、新しいものなら画面で尋ねる）を決めてから読む。
   * → { added：加えたレイヤ, repaired：直した数, lonely：付属のファイルがなく、フォルダを登録すればそろうかもしれないもの [{ job, layer（なければ、位置が分からず、まだ加えていない）, folder, place, about, first（加えたときの見た目） }] }
   */
  async run(given, { quiet = false } = {}) {
    const { project, view, status } = this, added = [], lonely = [], misfits = [], news = [];
    let repaired = 0;
    if (!given.length) return { added, repaired, lonely };
    const signal = this.begin(), tasks = await this.#readyTables(given);
    for (const [index, { job, targets = [], place, kind, known, folder, asHeight }] of tasks.entries()) {
      const { name } = job.file, prefix = tasks.length > 1 ? `（${index + 1}/${tasks.length}）` : '';
      const onProgress = (text, ratio) => status.setProgress({ text: `${prefix}${name}：${text}`, ratio });
      const failed = (error, target) => {
        const stopped = error.name === 'AbortError';
        if (error.noPlace && !target && !known && canAsk(job)) { lonely.push({ job, folder, place }); return; }
        if (error.needsWarp && !target) { misfits.push({ job, reason: explain(error) }); return; }
        const reason = stopped ? '読み込みを中止しました' : reasonOf(error);
        if (target) project.setDisplay(target, { reason });
        if (stopped || target) return;
        notify('error', `${name} を読み込めませんでした`, reason);
      };
      try {
        signal.throwIfAborted();
        const options = { signal, maxSize: view.maxTextureSize, onProgress, asHeight: asHeight || !!kind || (targets.length ? targets[0].saved.type === 'dem' : undefined) };
        const layers = await loadJob(job, options), filled = new Map();
        for (const target of targets) {
          try {
            this.#fill(target, layers, filled);
            repaired++;
          } catch (error) { failed(error, target); }
        }
        if (targets.length) continue;
        const { parts, source } = job, alone = job.kind === 'shp' && !source.entry && (!parts.dbf || !parts.prj), asks = alone && !known && canAsk(job);
        const found = await findLook(job, known);
        for (const layer of layers) {
          if (asks && !layer.epsg && !project.epsg && !looksLonLat(layer.sourceExtent)) {                    // 場所の手がかりが何もないときは、座標系を尋ねるより先に、フォルダの登録を案内する
            lonely.push({ job, folder, place });
            continue;
          }
          const item = await this.#add(layer, job, { place, kind, alone, found });
          if (!item) continue;
          added.push(layer);
          if (asks) lonely.push({ job, layer, folder, place, about: item.about, first: lookKey(layer) }); else news.push(item);      // 案内するものは、そちらでまとめて知らせる
        }
      } catch (error) {
        if (targets.length) targets.forEach((target) => failed(error, target)); else failed(error);
      }
    }
    this.finish(signal);
    this.showAdded(added);
    if (!quiet) announce(news);
    if (misfits.length) this.#offerWarp(misfits);
    return { added, repaired, lonely };
  }

  /** 座標系が合わず、重ねられなかったラスタ：投影変換の道具を、ファイルを入れた状態で開けるようにする */
  #offerWarp(misfits) {
    const title = misfits.length > 1 ? `${misfits.length} 枚のラスタは` : `${misfits[0].job.file.name} は`;
    notify('warning', `${title}、そのままでは重ねられません`, [...new Set(misfits.map(({ reason }) => reason)), '「ラスタ投影変換」で、地図に重ねられる座標系の、新しいファイルを作れます。'], [['ラスタ投影変換…', () => this.openWarp(misfits.map(({ job }) => job))]]);
  }

  /** CSV の組に、読み方の設定を付ける（.ygis に記録がなければ、画面で尋ねる）→ 読み込む組。やめたら、その CSV と残りの CSV は除く */
  async #readyTables(given) {
    const { project } = this, tasks = given.flatMap(byReading), isUnready = ({ job }) => job.kind === 'csv' && !job.table, waiting = tasks.filter(isUnready);
    for (const [i, task] of waiting.entries()) {
      const { job, targets = [] } = task;
      try {
        const answer = await askTable(job, { mark: waiting.length > 1 ? `（${i + 1}/${waiting.length}）` : '', epsg: project.epsg, extent: project.extent() });
        if (!answer) break;
        task.job = { ...answer.job, table: answer.table, epsg: answer.epsg };
      } catch (error) {
        const reason = explain(error, UNREADABLE);
        if (targets.length) targets.forEach((target) => project.setDisplay(target, { reason })); else notify('error', `${job.file.name} を読み込めませんでした`, reason);
      }
    }
    return tasks.filter((task) => !isUnready(task));
  }

  /** 見つからなかったレイヤを、読み込んだものに入れ替える。filled：データの番号 → 入れ終えたレイヤ（複製は、同じデータを共有する） */
  #fill(target, layers, filled) {
    const { project } = this, { saved } = target;
    const loaded = layers.find((l) => l.type === saved.type && l.geometry === saved.geometry);
    if (!loaded) throw new Problem({ dem: '数値のラスタではなく、写真・図面の画像です。', photo: '写真・図面の画像ではなく、数値のラスタです。' }[saved.type] ?? `${GEOMETRY_NAMES[saved.geometry]}のデータがありません。`);
    const twin = saved.data !== undefined && filled.get(saved.data);
    let layer = loaded;
    if (twin) layer = twin.duplicate();
    else if ([...filled.values()].includes(loaded)) layer = loaded.isRaster ? loaded.duplicate() : new VectorLayer(loaded.name, loaded.data.copy());
    layer.epsg ??= saved.epsg;
    if (layer.isRaster && getCrs(layer.epsg).zone !== project.crs.zone) throw new Problem('座標系が、このプロジェクトと違います。');
    this.checkPlace(layer);
    if (layer.data.damage) notify('warning', `${target.name} のファイルが壊れています`, layer.data.damage);
    applySaved(layer, { ...saved, uid: target.uid, name: target.name, visible: target.visible, opacity: target.opacity });
    project.replace(target, layer);
    filled.set(saved.data ?? Symbol('番号なし'), layer);
  }

  /**
   * 解析・変換のツールの入力にするファイルを選んで、読み込む。レイヤには加えない → レイヤの一覧（選ばなかったら空）
   * what：'heights'（標高のラスタ）・'rasters'（写真も含むラスタ。値はまだ読まず、大きさ・位置・座標系だけを調べた RasterFile にする）・'areas'（面）・'shapes'（点・線・面）・'tables'（座標のない表。いつも1つだけ）、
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

  /** 新しいレイヤを加える → お知らせの内容（座標系が選ばれず、加えなかったときは null）。alone：.shp に付属のファイルが足りないか、kind：分かっている、ラスタの種類、found：同じ名前のスタイルファイル（style-files.js の findLook） */
  async #add(layer, job, { place, kind: given, alone, found }) {
    const { project } = this, { isRaster } = layer, { name } = job.file;
    if (!layer.epsg && !isRaster) {          // 座標系の情報（.prj）がないとき：値が緯度・経度らしければそれ、そうでなければ地図と同じとみなす
      layer.epsg = looksLonLat(layer.sourceExtent) ? 4326 : project.epsg;
      layer.data.crsAssumed = !!layer.epsg;
    }
    if (!layer.epsg) {
      layer.epsg = await askCrs({
        title: '座標系を選んでください', geographic: !isRaster, epsg: project.epsg,
        text: `「${name}」には、座標系の情報${job.kind === 'shp' ? '（.prj）' : ''}がありません。`,
      });
    }
    if (!layer.epsg) {
      notify('info', '読み込みを中止しました', `${name} の座標系が選ばれていません。`);
      return null;
    }
    this.checkPlace(layer);
    if (!await this.#prepareCrs(layer)) return null;
    this.#warnIfFar(layer);
    if (layer.type === 'dem') {
      const kind = given ?? found?.look?.kind ?? kindByName(layer.name) ?? kindByValues(layer, project);
      if (kind !== 'dem') layer.setKind(kind);
    }
    const { notes, isWarning } = applyLook(layer, found);
    project.add(layer, place ?? { index: this.#placeOf(layer) });
    const item = newsOf(layer, this, job, alone);
    return { ...item, notes: [...item.notes, ...notes], isWarning: item.isWarning || isWarning };
  }

  /** ラスタの種類を変える（右クリックや「プロパティ」の「種類」） */
  setKind(layer, kind) {
    this.project.setKind(layer, kind);
    const text = kind === 'dem' ? overlapNote(layer, this.project) : '';
    if (text) notify('info', `種類を ${RASTER_KINDS[kind]} にしました`, text);
  }

  /**
   * 新しいレイヤを入れる位置。点・線・面は一番上、写真・背景図・DEM 以外のラスタは、点・線・面のすぐ下。
   * DEM は、ほかのラスタや写真を隠さないよう、さらにその下
   */
  #placeOf(layer) {
    if (layer.type === 'vector') return 0;
    const { children } = this.project.root, inside = (node) => (node.type === 'group' ? node.layers : [node]);
    const under = children.findIndex((node) => !inside(node).every((l) => ['vector', 'flow'].includes(l.type))), top = under < 0 ? children.length : under;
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
      if (!crs || !project.hasRaster) project.setCrs(layer.epsg);
    } else if (isPlane(layer.epsg)) {
      if (!project.extent()) project.setCrs(layer.epsg);
    } else if (!crs) {
      if (!await this.chooseZone(layer.sourceExtent ? zoneFor(layer.sourceExtent, layer.epsg) : undefined)) return false;
    }
    const { datum } = project.crs;
    if (own.datum !== datum && own.datum.startsWith('JGD')) {
      notify('warning', '測地系が違います', `${layer.name} は ${own.datum}、地図は ${datum} です。数 cm〜数 m ずれることがあります。`);
    }
    return true;
  }

  /** 地図の座標系を選んでもらう → 選ばれたか。epsg：最初に選んでおくもの */
  async chooseZone(epsg) {
    const chosen = await askCrs({ title: '地図の座標系を選んでください', epsg });
    if (chosen) this.project.setCrs(chosen);
    return !!chosen;
  }

  /** ほかのレイヤから遠く離れているときは、系番号の選び間違いなどを疑ってもらう（加える前に呼ぶ） */
  #warnIfFar(layer) {
    const all = this.project.extent();
    if (!all || !(layer.extent ?? layer.sourceExtent)) return;
    if (layer.type === 'vector') layer.data.projectTo(this.project.epsg);
    const gap = gapBetween(layer.extent, all);
    if (gap > FAR) notify('warning', '場所が離れています', `${layer.name} は、ほかのレイヤから約 ${num(gap / 1000)} km 離れています。座標系（系番号）を確認してください。`);
  }

  /** 写真として加えたものを、数値のラスタとして読み直して、入れ替える */
  async readAsHeight(photo, job) {
    const { project } = this, { parent } = photo;
    if (!project.layers.includes(photo)) return;
    const { added } = await this.run([{ job, place: { parent, index: parent.children.indexOf(photo) }, known: true, asHeight: true }]);
    if (added.length) project.remove([photo]);
  }

  /** 加えたレイヤが画面に入っていなければ、見える所まで動かす */
  showAdded(added) {
    const { project, view } = this;
    if (!added.length || added.length === project.layers.filter((l) => l.extent).length) return;      // 最初のレイヤは、地図が自分で合わせる
    const seen = view.viewExtent();
    if (added.some((l) => l.isRaster) || !seen || !added.some((l) => l.extent && boxesMeet(l.extent, seen))) view.zoomToAll();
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
