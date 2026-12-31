/** 受け取ったファイルを読み込んで、プロジェクトに加える。元ファイルが見つからなかったレイヤの修復も、同じ道筋で行う */
import { getCrs, isPlane, looksLonLat, suggestZone, toLonLat } from '../core/crs.js';
import { num, short } from '../core/format.js';
import { explain, Problem } from '../core/problem.js';
import { sampleOf } from '../core/samples.js';
import { getSetting } from '../core/settings.js';
import { shareOf } from '../core/surface.js';
import { folders } from '../io/folders.js';
import { usableTable } from '../io/csv.js';
import { applySaved } from '../io/project-file.js';
import { isStyle, loadJob, pickFiles, sortOut, UNREADABLE } from '../io/open-files.js';
import { kindByName, RASTER_KINDS } from '../layers/dem-layer.js';
import { GEOMETRY_NAMES, VectorLayer } from '../layers/vector-layer.js';
import { TileLayer } from '../layers/tile-layer.js';
import { askCrs, askFolder } from '../ui/dialogs.js';
import { notify } from '../ui/messages.js';
import { askSamples } from '../ui/sample-dialog.js';
import { askTable } from '../ui/table-dialog.js';
import { chooseLayerCrs } from './layer-crs.js';
import { kindByValues } from './raster-kind.js';
import { applyLook, findLook } from './style-files.js';

const NO_TABLE = '属性（.dbf）がないため、番号のフィールド「id」を付けました';
const FAR = 1e5;                  // ほかのレイヤからこれ以上離れていたら、座標系の間違いを疑って知らせる m

const gapBetween = (a, b) => Math.hypot(Math.max(a[0] - b[2], 0, b[0] - a[2]), Math.max(a[1] - b[3], 0, b[1] - a[3]));
const sizeOf = ({ extent: [west, south, east, north] }) => `東西 ${num(east - west)} m × 南北 ${num(north - south)} m`;
const assumed = (layer) => (layer.epsg === 4326 ? '座標系の情報がないため、緯度・経度とみなしました' : '座標系の情報がないため、地図と同じとみなしました');
const intersects = (a, b) => a[0] < b[2] && b[0] < a[2] && a[1] < b[3] && b[1] < a[3];
/** 見た目が変わったかを、比べるためのもの */
const lookKey = ({ style, opacity }) => JSON.stringify([style, opacity]);
/** 見つからなかったレイヤの記録 saved に、使える種類のファイルか */
const fits = (job, saved) => (job.kind === 'dem') === ['dem', 'photo'].includes(saved.type) && (job.kind !== 'csv' || saved.geometry === 'point');
/** 地面の上に重ねて見るラスタ（DCM・DSM・その他）か */
const isOverlay = (layer) => layer.type === 'dem' && layer.kind !== 'dem';
/** CSV の組を、読み方の設定が同じレイヤごとに分ける（1つのファイルを、違う設定で2度加えることがある） */
function byTable(task) {
  const { job, targets = [] } = task, groups = new Map();
  if (job.kind !== 'csv' || !targets.length) return [{ ...task }];
  for (const target of targets) {
    const { source, epsg } = target.saved, table = getCrs(epsg) ? usableTable(source.table) : null, key = JSON.stringify([table, epsg]);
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
  #running = null;               // 読み込み中の中止の合図（AbortController）

  constructor(project, view, status) {
    Object.assign(this, { project, view, status });
  }

  abort() { this.#running?.abort(new DOMException('中止しました', 'AbortError')); }

  /** 読み込み中の表示を始める → 中止の合図 */
  #begin() {
    document.body.classList.add('loading');
    this.#running = new AbortController();
    return this.#running.signal;
  }

  #finish({ aborted }) {
    if (aborted) notify('info', '読み込みを中止しました');
    this.#running = null;
    document.body.classList.remove('loading');
    this.status.setProgress(null);
  }

  /**
   * ファイルを開く → 加えたレイヤの一覧。
   * .ygis があればプロジェクトとして開き、見つからなかったレイヤと同じ名前のファイルなら、そのレイヤを直す。
   * .shp や .tif だけが渡されたときは、分かるフォルダの中なら、付属のファイル（.dbf・.shx・.prj・.tfw）も自動でそろえる。
   * 分からないフォルダなら、読み込んだあとに、フォルダの登録を案内する。place：入れる場所 { parent, index }、quiet：読み込めたことを知らせないか、withTexts：.txt も CSV として開くか（省略すると、.txt だけを渡されたとき）
   */
  async open(given, { place = null, quiet = false, withTexts } = {}) {
    const { entries, known, waiting } = await folders.complete(given);
    if (!entries.length) return [];
    if (this.#running) {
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
    const tasks = jobs.sort((a, b) => orderOf(a) - orderOf(b)).map((job) => ({ job, targets: this.#missingFor(job), place, known: known.has(job.file), folder: waiting.get(job.file) }));
    const { added, repaired, lonely } = await this.run(tasks, { quiet });
    this.reportRepair(repaired);
    if (lonely.length) added.push(...await this.#completeFolder(lonely, getSetting('folderGuide', true)));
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
   * 仕分け済みの組を順に読み込む。tasks = [{ job, targets（見つからなかったレイヤ。あれば、その場所に入れる）, place（新しく加える場所）,
   *   known（同じフォルダの中は、もう確かめたか）, folder（許可すれば、中を確かめられるフォルダ）, asHeight（写真ではなく、数値のデータとして読むか） }]。quiet：読み込めたことを知らせないか
   * CSV の組は、読み方の設定（見つからなかったレイヤなら .ygis の記録、新しいものなら画面で尋ねる）を決めてから読む。
   * → { added：加えたレイヤ, repaired：直した数, lonely：付属のファイルがなく、フォルダを登録すればそろうかもしれないもの [{ job, layer（なければ、位置が分からず、まだ加えていない）, folder, place, about, first（加えたときの見た目） }] }
   */
  async run(given, { quiet = false } = {}) {
    const { project, view, status } = this, added = [], lonely = [], news = [];
    let repaired = 0;
    if (!given.length) return { added, repaired, lonely };
    const signal = this.#begin(), tasks = await this.#readyTables(given);
    for (const [index, { job, targets = [], place, known, folder, asHeight }] of tasks.entries()) {
      const { name } = job.file, prefix = tasks.length > 1 ? `（${index + 1}/${tasks.length}）` : '';
      const onProgress = (text, ratio) => status.setProgress({ text: `${prefix}${name}：${text}`, ratio });
      const failed = (error, target) => {
        const stopped = error.name === 'AbortError';
        if (error.noPlace && !target && !known && canAsk(job)) { lonely.push({ job, folder, place }); return; }
        const reason = stopped ? '読み込みを中止しました' : explain(error, UNREADABLE);
        if (target) project.setDisplay(target, { reason });
        if (stopped || target) return;
        notify('error', `${name} を読み込めませんでした`, reason);
      };
      try {
        signal.throwIfAborted();
        const options = { signal, maxSize: view.maxTextureSize, onProgress, asHeight: asHeight || targets.some(({ saved }) => saved.type === 'dem') };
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
          const item = await this.#add(layer, job, { place, alone, found });
          if (!item) continue;
          added.push(layer);
          if (asks) lonely.push({ job, layer, folder, place, about: item.about, first: lookKey(layer) }); else news.push(item);      // 案内するものは、そちらでまとめて知らせる
        }
      } catch (error) {
        if (targets.length) targets.forEach((target) => failed(error, target)); else failed(error);
      }
    }
    this.#finish(signal);
    this.#showAdded(added);
    if (!quiet) this.#announce(news);
    return { added, repaired, lonely };
  }

  /** CSV の組に、読み方の設定を付ける（.ygis に記録がなければ、画面で尋ねる）→ 読み込む組。やめたら、その CSV と残りの CSV は除く */
  async #readyTables(given) {
    const { project } = this, tasks = given.flatMap(byTable), isUnready = ({ job }) => job.kind === 'csv' && !job.table, waiting = tasks.filter(isUnready);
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
    this.#checkPlace(layer);
    if (layer.data.damage) notify('warning', `${target.name} のファイルが壊れています`, layer.data.damage);
    applySaved(layer, { ...saved, uid: target.uid, name: target.name, visible: target.visible, opacity: target.opacity });
    project.replace(target, layer);
    filled.set(saved.data ?? Symbol('番号なし'), layer);
  }

  /**
   * 解析・変換のツールの入力にするファイルを選んで、読み込む。レイヤには加えない → レイヤの一覧（選ばなかったら空）
   * what：'heights'（標高のラスタ。1枚だけ）か 'areas'（面。何枚でも）、progress = { onProgress(文字, 0〜1), signal }
   */
  async readAside(what, progress) {
    const { entries } = await folders.complete(await pickFiles(what)), { jobs, broken } = await sortOut(entries), isRaster = what === 'heights', wanted = jobs.filter(({ kind }) => (kind === 'dem') === isRaster && kind !== 'csv'), layers = [];
    if (!entries.length) return [];
    if (isRaster && wanted.length > 1) throw new Problem(`標高のラスタは、1枚だけ選んでください（${wanted.length} 枚あります）。`);
    for (const job of wanted) {
      const loaded = await loadJob(job, { ...progress, maxSize: this.view.maxTextureSize, asHeight: true }).catch((error) => { throw error.name === 'AbortError' ? error : new Problem(`${job.file.name}：${explain(error, UNREADABLE)}`); });
      layers.push(...loaded.filter((layer) => isRaster || (layer.geometry === 'polygon' && layer.features.length)));
    }
    if (!layers.length) throw new Problem(broken.length ? broken[0].join('：') : isRaster ? '標高のラスタ（.tif）を選んでください。' : 'ポリゴン（面）がありません。');
    if (layers.some(({ epsg }) => epsg !== layers[0].epsg)) throw new Problem('座標系の違うファイルは、いっしょに使えません。');
    return layers;
  }

  /** 新しいレイヤを加える → お知らせの内容（座標系が選ばれず、加えなかったときは null）。alone：.shp に付属のファイルが足りないか、found：同じ名前のスタイルファイル（style-files.js の findLook） */
  async #add(layer, job, { place, alone, found }) {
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
    this.#checkPlace(layer);
    if (!await this.#prepareCrs(layer)) return null;
    this.#warnIfFar(layer);
    if (layer.type === 'dem') {
      const kind = found?.look?.kind ?? kindByName(layer.name) ?? kindByValues(layer, project);
      if (kind !== 'dem') layer.setKind(kind);
    }
    const { notes, isWarning } = applyLook(layer, found);
    project.add(layer, place ?? { index: this.#placeOf(layer) });
    const item = { dem: () => this.#rasterNews(layer), photo: () => this.#photoNews(layer, job), vector: () => this.#vectorNews(layer, job, alone) }[layer.type]();
    return { ...item, notes: [...item.notes, ...notes], isWarning: item.isWarning || isWarning };
  }

  /** ラスタの種類を変える（右クリックや「プロパティ」の「種類」） */
  setKind(layer, kind) {
    this.project.setKind(layer, kind);
    const text = kind === 'dem' ? this.#overlapNote(layer) : '';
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
  #checkPlace(layer) {
    const box = layer.type === 'vector' && getCrs(layer.epsg).kind === 'geographic' && layer.sourceExtent;
    if (box && Math.max(...box.map(Math.abs)) > 180) throw new Problem('緯度・経度の座標系なのに、座標の値が大きすぎます。元のソフトで座標系を確認してください。');
  }

  /** 地図の座標系を決める・確かめる → 続けてよいか */
  async #prepareCrs(layer) {
    const { project } = this, own = getCrs(layer.epsg), { crs } = project;
    if (layer.isRaster) {
      if (crs && crs.zone !== own.zone && project.hasRaster) {
        throw new Problem(`第${own.zone}系 のデータは、このプロジェクト（第${crs.zone}系）に重ねられません。QGIS などで、系をそろえてください。`);
      }
      if (!crs || !project.hasRaster) project.setCrs(layer.epsg);
    } else if (isPlane(layer.epsg)) {
      if (!project.extent()) project.setCrs(layer.epsg);
    } else if (!crs) {
      const [west, south, east, north] = layer.sourceExtent ?? [135, 35, 135, 35];
      const [lon, lat] = toLonLat(layer.epsg, (west + east) / 2, (south + north) / 2);
      if (!await this.chooseZone(suggestZone(lon, lat))) return false;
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

  // ---- 読み込んだことのお知らせ ----

  /** 読み込んだものを、まとめて1枚で知らせる。news = [{ about（ひとことの説明）, notes（注意や使い方）, actions, isWarning }] */
  #announce(news) {
    if (!news.length) return;
    const isOne = news.length === 1, notes = [...new Set(news.flatMap((item) => item.notes))], kind = news.some(({ isWarning }) => isWarning) ? 'warning' : notes.length ? 'info' : 'success';
    const actions = isOne ? news[0].actions : news.flatMap(({ name, actions: list }) => list.map(([label, run]) => [`${name}：${label}`, run]));
    notify(kind, isOne ? '読み込みました' : `${news.length} 件のデータを読み込みました`, [...news.map(({ about }) => about), ...notes], actions);
  }

  #rasterNews(layer) {
    const { project } = this, { grid, kind, drawn } = layer, notes = [], actions = [];
    if (grid.step > 1) notes.push(`広いため、${grid.step}×${grid.step} セルの平均（${short(layer.rx)} m メッシュ）で計算・表示します`);
    else if (drawn.rx > layer.rx) notes.push(`広いため、${short(drawn.rx)} m メッシュで表示します（計測は、元の ${short(grid.rx)} m メッシュのまま）`);
    if (kind === 'dem') notes.push(this.#overlapNote(layer));
    if (kind === 'dsm' && !project.hasDem) {
      notes.push('計測には、DEM が必要です（この DSM で代えることもできます）');
      actions.push(['DEM として使う', () => this.setKind(layer, 'dem')]);
    }
    return { name: layer.name, about: `${layer.name}：${RASTER_KINDS[kind]}・${sizeOf(layer)}・${short(grid.rx)} m メッシュ`, notes: notes.filter(Boolean), actions, isWarning: grid.step > 1 };
  }

  /** ほかの DEM と重なっているときの、どちらを使うかの説明（重なっていなければ、空の文字） */
  #overlapNote(layer) {
    const { ground } = this.project, at = ground.indexOf(layer), others = ground.filter((dem) => dem !== layer && intersects(dem.extent, layer.extent) && shareOf(dem, layer) > 0);
    if (at < 0 || !others.length) return '';
    const upper = others.find((dem) => ground.indexOf(dem) < at);
    return `DEM が重なる所では、上にある「${(upper ?? layer).name}」を、3D と計測に使います`;
  }

  #photoNews(layer, job) {
    const { grid, data } = layer, notes = [], actions = [];
    if (grid.step > 1) notes.push(`広いため、1画素 ${short(data.rx)} m で表示します`);
    if (grid.gray) {
      notes.push('白黒の画像として読み込みました');
      actions.push(['数値のデータとして読み直す', () => this.#readAsHeight(layer, job)]);
    }
    return { name: layer.name, about: `${layer.name}：写真・図面・${sizeOf(layer)}・1画素 ${short(grid.rx)} m`, notes, actions };
  }

  /** 写真として加えたものを、数値のラスタとして読み直して、入れ替える */
  async #readAsHeight(photo, job) {
    const { project } = this, { parent } = photo;
    if (!project.layers.includes(photo)) return;
    const { added } = await this.run([{ job, place: { parent, index: parent.children.indexOf(photo) }, known: true, asHeight: true }]);
    if (added.length) project.remove([photo]);
  }

  #vectorNews(layer, job, alone) {
    const { damage, notes: told } = layer.data, notes = [damage, ...told].filter(Boolean), actions = [];
    if (alone && !job.parts.dbf) notes.push(NO_TABLE);
    if (layer.data.crsAssumed) {
      notes.push(assumed(layer));
      actions.push(['座標系を選び直す…', () => chooseLayerCrs(layer, this)]);
    }
    if (alone && !job.source.files[0].handle) notes.push('属性と座標系も使うときは、.shp・.shx・.dbf・.prj をまとめて選んでください');
    return { name: layer.name, about: `${layer.name}：${GEOMETRY_NAMES[layer.geometry]} ${num(layer.features.length)} 件・${getCrs(layer.epsg).short}`, notes, actions, isWarning: !!damage || told.length > 0 };
  }

  // ---- 1つだけ渡されたファイルの、付属のファイルをそろえる ----

  /**
   * 入っているフォルダを登録（または許可）してもらい、付属のファイルもそろえて読み直す → 新しく加えたレイヤ。
   * lonely：run の結果、guide：先に案内の小窓を出すか（出さないときは、お知らせのボタンから始める）
   */
  async #completeFolder(lonely, guide) {
    if (!guide) return this.#goWithout(lonely);
    const added = [];
    let left = lonely, problem = '';
    while (left.length) {
      const known = left.find((item) => item.folder)?.folder, group = known ? left.filter((item) => item.folder === known) : left;
      if (!await askFolder({ files: group.map(({ job, layer }) => ({ name: job.file.name, isShown: !!layer })), folder: known?.name, problem })) break;
      const folder = known ?? await folders.pick(group[0].job.source.files[0].handle);
      if (!folder || (known && !await folders.unlock(known))) break;
      const inside = [];
      for (const item of group) if (await folder.resolve(item.job.source.files[0].handle)) inside.push(item);
      problem = inside.length ? '' : `選んだフォルダ「${folder.name}」の中に、${group[0].job.file.name} がありません。`;
      if (!inside.length) continue;
      if (!known) await folders.add(folder);
      added.push(...await this.#reload(inside, folder));
      left = left.filter((item) => !inside.includes(item));
    }
    if (left.length) added.push(...await this.#goWithout(left));
    return added;
  }

  /** 登録しなかったとき：できるところまで読み込んで、あとからでも登録できることを知らせる → 新しく加えたレイヤ */
  async #goWithout(lonely) {
    const isShape = ({ job, layer }) => !layer && job.kind === 'shp', rest = lonely.filter((item) => !isShape(item));
    if (rest.length) this.#remind(rest);
    return (await this.run(lonely.filter(isShape).map(({ job, place }) => ({ job, place, known: true })))).added;       // 位置の分からない .shp は、座標系を選んでもらう
  }

  #remind(lonely) {
    const again = [lonely[0].folder ? 'フォルダを許可して読み込む…' : 'フォルダを登録して読み込む…', () => this.#completeFolder(lonely, true)];
    const hidden = lonely.filter(({ layer }) => !layer), shown = lonely.filter(({ layer }) => layer), names = (list) => list.map(({ job }) => job.file.name).join('、');
    if (hidden.length) notify('warning', `${names(hidden)} は、まだ表示していません`, '位置情報のファイル（.tfw など）が必要です。', [again]);
    if (!shown.length) return;
    const [{ layer, job }] = shown, text = shown.flatMap((item) => [item.about, item.layer.data.damage].filter(Boolean)), actions = [again];
    if (!job.parts.dbf) text.push(NO_TABLE);
    if (layer.data.crsAssumed) {
      text.push(assumed(layer));
      if (shown.length === 1) actions.push(['座標系を選び直す…', () => chooseLayerCrs(layer, this)]);
    }
    notify('info', `${names(shown)} は、図形だけを読み込みました`, text, actions);
  }

  /** フォルダの中から付属のファイルをそろえて、読み直す（表示済みのものは、名前・見た目・重ね順をそのままに入れ替える） → 新しく加えたレイヤ */
  async #reload(lonely, folder) {
    const { project } = this, given = lonely.map(({ job }) => ({ handle: job.source.files[0].handle, file: job.file })), { entries } = await folders.complete(given);
    const { jobs } = await sortOut(entries), jobOf = ({ job }) => jobs.find(({ file }) => file === job.file), added = [], lacking = [], notes = [];
    for (const { layer, job, first } of lonely.filter((item) => item.layer)) {
      if (!project.layers.includes(layer) || layer.data.dirty) continue;                    // 待っている間に、取り除いたか編集した
      const whole = jobOf({ job });
      if (whole.source.files.length === 1) { lacking.push(whole.file.name); continue; }
      let loaded;
      try {
        [loaded] = await loadJob(whole, { signal: new AbortController().signal, maxSize: this.view.maxTextureSize, onProgress() {} });
        if (loaded.epsg) this.#checkPlace(loaded); else Object.assign(loaded.data, { epsg: layer.epsg, crsAssumed: layer.data.crsAssumed });
      } catch (error) {
        notify('error', `${whole.file.name} の付属のファイルを読み込めませんでした`, explain(error, UNREADABLE));
        continue;
      }
      if (loaded.data.damage) notes.push(loaded.data.damage);
      const found = await findLook(whole, true);
      for (const twin of project.layers.filter((l) => l.data === layer.data)) {
        const { uid, name, style, visible, opacity, expanded } = twin, fresh = Object.assign(loaded.duplicate(), { uid, name, style, visible, opacity, expanded });
        if (lookKey(twin) === first) notes.push(...applyLook(fresh, found).notes);                       // まだ見た目を変えていなければ、同じ名前のスタイルファイルを使う
        project.replace(twin, fresh);
        added.push(fresh);
      }
    }
    if (added.some(({ extent }) => extent)) this.#showAdded(added);
    if (lacking.length) notify('warning', '付属のファイルが見つかりません', `フォルダ「${folder.name}」に、${lacking.join('、')} の .dbf・.prj がありません。`);
    const { added: more } = await this.run(lonely.filter(({ layer }) => !layer).map((item) => ({ job: jobOf(item), place: item.place, known: true })));
    if (added.length || more.length) {
      notify('success', `フォルダ「${folder.name}」から読み込みました`, ['次からは、このフォルダの .shp や .tif を1つ開くだけで、付属のファイルも読み込みます。', ...new Set(notes)]);
    }
    return [...added, ...more];
  }

  /** 加えたレイヤが画面に入っていなければ、見える所まで動かす */
  #showAdded(added) {
    const { project, view } = this;
    if (!added.length || added.length === project.layers.filter((l) => l.extent).length) return;      // 最初のレイヤは、地図が自分で合わせる
    const seen = view.viewExtent();
    if (added.some((l) => l.isRaster) || !seen || !added.some((l) => l.extent && intersects(l.extent, seen))) view.zoomToAll();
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

  /** 付属のサンプルデータを、選んで読み込む */
  async openSamples() {
    const { project } = this;
    if (this.#running) return;
    const chosen = await askSamples((url) => project.layers.some((layer) => layer.source?.url === url));
    if (!chosen) return;
    const signal = this.#begin();
    this.status.setProgress({ text: 'サンプルデータを読み込んでいます', ratio: 0 });
    const found = (await Promise.all(chosen.map(({ url }) => fetchSample(url, signal).catch(() => null)))).filter(Boolean);
    this.#finish(signal);
    if (signal.aborted) return;
    if (found.length < chosen.length) notify('error', `サンプルデータ${found.length ? 'の一部' : ''}を読み込めませんでした`, 'インターネットにつながる所で、もう一度お試しください。');
    const added = await this.open(found.flat(), { quiet: true }), has = (kind) => added.some((layer) => sampleOf(layer.source.url).kind === kind);
    if (!added.length) return;
    notify('success', added.length > 1 ? `サンプルデータを ${added.length} 件読み込みました` : `「${added[0].name}」を読み込みました`, [
      has('dem') && '「2D ⇄ 3D」で、立体に切り替わります',
      !project.hasDem && '3D と計測には、サンプルDEM も必要です',
    ].filter(Boolean));
  }
}

/** 付属のサンプルを取り寄せる → open-files.js の entry の一覧（本体と、一緒に使うファイル）。url は、.ygis に記録されていたものでもよい。signal：中止の合図 */
export async function fetchSample(url, signal) {
  const sample = sampleOf(url);
  if (!sample) throw new Problem('このサンプルデータは、今の版にはありません。');
  return Promise.all([url, ...sample.parts.map((extension) => url.replace(/[^.]+$/, extension))].map(async (address) => {
    const response = await fetch(address, { signal }).catch(() => signal?.throwIfAborted());
    if (!response?.ok) throw new Problem('サンプルデータを取り寄せられません。インターネットにつながる所で、もう一度お試しください。');
    return { url, name: sample.name, credit: sample.credit, file: new File([await response.blob()], address.slice(address.lastIndexOf('/') + 1)), handle: null };
  }));
}
