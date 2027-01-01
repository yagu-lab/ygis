/**
 * 1つだけ渡された .shp や .tif の、付属のファイル（.dbf・.prj・.tfw など）をそろえる（loader.js で使う）。
 *  そろっていなかったもの lonely = [{ job, layer（なければ、位置が分からず、まだ加えていない）, folder（許可すれば、中を確かめられるフォルダ）, place, news（加えたときの説明）, first（加えたときの見た目） }] は、Loader の run の結果。
 */
import { explain } from '../core/problem.js';
import { folders } from '../io/folders.js';
import { loadJob, sortOut, UNREADABLE } from '../io/open-files.js';
import { askFolder } from '../ui/dialogs.js';
import { notify } from '../ui/messages.js';
import { gather } from './load-news.js';
import { applyLook, findLook } from './style-files.js';

/** 見た目が変わったかを、比べるためのもの */
export const lookKey = ({ style, opacity }) => JSON.stringify([style, opacity]);
const namesOf = (lonely) => lonely.map(({ job }) => job.file.name).join('、');

/**
 * 付属のファイルのないものを、どうするか尋ねる（フォルダを登録してそろえる・このまま読み込む・やめる）→ 新しく加えたレイヤ。
 * guide：尋ねるか（尋ねないときは、このまま読み込む。フォルダは、お知らせのボタンから登録できる）
 */
export async function completeFolder(loader, lonely, guide) {
  if (!guide) return goWithout(loader, lonely);
  const added = [];
  let left = lonely, problem = '';
  while (left.length) {
    const group = sameFolder(left), answer = await askFolder({ files: group.map(({ job, layer }) => ({ name: job.file.name, isShown: !!layer })), folder: group[0].folder?.name, problem });
    if (answer === null) {
      const shown = left.map(({ layer }) => layer).filter((layer) => loader.project.layers.includes(layer));      // 図形だけを表示していたものも、取り除く
      if (shown.length) loader.project.remove(shown);
      return added;
    }
    if (!answer) return [...added, ...await goWithout(loader, left)];
    const { folder, inside } = await openFolder(group);
    problem = folder && !inside.length ? `選んだフォルダ「${folder.name}」の中に、${group[0].job.file.name} がありません。` : '';
    if (inside.length) added.push(...await reload(loader, inside, folder));
    left = left.filter((item) => !inside.includes(item));
  }
  return added;
}

/** いっしょに開けるもの：登録済みのフォルダの中のものがあれば、そのフォルダのもの。なければ、すべて */
function sameFolder(lonely) {
  const known = lonely.find(({ folder }) => folder)?.folder;
  return known ? lonely.filter(({ folder }) => folder === known) : lonely;
}

/** フォルダを選ぶ画面（登録済みなら、許可の確認）を開いて、登録する → { folder（やめたら null）, inside：group のうち、その中にあったもの } */
async function openFolder(group) {
  const [{ folder: known, job }] = group, folder = known ?? await folders.pick(job.source.files[0].handle), inside = [];
  if (!folder || (known && !await folders.unlock(known))) return { folder: null, inside };
  for (const item of group) if (await folder.resolve(item.job.source.files[0].handle)) inside.push(item);
  if (inside.length && !known) await folders.add(folder);
  return { folder, inside };
}

/** このまま読み込む：位置の分からない .shp は座標系を選んでもらい、ほかは、図形だけを読み込んだことと、あとからフォルダを登録できることを知らせる → 新しく加えたレイヤ */
async function goWithout(loader, lonely) {
  const isShape = ({ job, layer }) => !layer && job.kind === 'shp', rest = lonely.filter((item) => !isShape(item));
  if (rest.length) remind(loader, rest);
  return (await loader.run(lonely.filter(isShape).map(({ job, place }) => ({ job, place, known: true })))).added;
}

function remind(loader, lonely) {
  const shown = lonely.filter(({ layer }) => layer), hidden = lonely.filter(({ layer }) => !layer), { lines, actions } = gather(shown.map(({ news }) => news));
  if (hidden.length) lines.push(`${shown.length ? `${namesOf(hidden)} は、まだ表示していません。` : ''}位置情報のファイル（.tfw など）が必要です`);
  notify(shown.length ? 'info' : 'warning', shown.length ? `${namesOf(shown)} は、図形だけを読み込みました` : `${namesOf(hidden)} は、まだ表示していません`, lines,
    [[lonely[0].folder ? 'フォルダを許可して読み込む…' : 'フォルダを登録して読み込む…', () => openDirectly(loader, lonely)], ...(shown.length === 1 ? actions : []), ...loader.wayTo(shown.map(({ layer }) => layer))]);
}

/** お知らせのボタンから：案内の小窓を挟まずに、フォルダを選ぶ画面を直接開いて、読み直す */
async function openDirectly(loader, lonely) {
  const { folder, inside } = await openFolder(sameFolder(lonely)), left = lonely.filter((item) => !inside.includes(item));
  if (!folder) return;
  if (inside.length) await reload(loader, inside, folder);
  if (left.length) notify('warning', `${namesOf(left)} は、フォルダ「${folder.name}」にありません`, '', [['別のフォルダを選ぶ…', () => openDirectly(loader, left)]]);
}

/** フォルダの中から付属のファイルをそろえて、読み直す（表示済みのものは、名前・見た目・重ね順をそのままに入れ替える） → 新しく加えたレイヤ */
async function reload(loader, lonely, folder) {
  const { project } = loader, given = lonely.map(({ job }) => ({ handle: job.source.files[0].handle, file: job.file })), { entries } = await folders.complete(given);
  const { jobs } = await sortOut(entries), jobOf = ({ job }) => jobs.find(({ file }) => file === job.file), added = [], lacking = [], notes = [];
  let isMoved = false;                                                                                 // 座標系が分かって、場所が変わったか
  for (const { layer, job, first } of lonely.filter((item) => item.layer)) {
    if (!project.layers.includes(layer) || layer.data.dirty) continue;                    // 待っている間に、取り除いたか編集した
    const whole = jobOf({ job });
    if (whole.source.files.length === 1) { lacking.push(whole.file.name); continue; }
    let loaded;
    try {
      [loaded] = await loadJob(whole, { signal: new AbortController().signal, maxSize: loader.view.maxTextureSize, onProgress() {} });
      if (loaded.epsg) loader.checkPlace(loaded); else Object.assign(loaded.data, { epsg: layer.epsg, crsAssumed: layer.data.crsAssumed });
    } catch (error) {
      notify('error', `${whole.file.name} の付属のファイルを読み込めませんでした`, explain(error, UNREADABLE));
      continue;
    }
    if (loaded.data.damage) notes.push(loaded.data.damage);
    isMoved ||= loaded.epsg !== layer.epsg;
    const found = await findLook(whole, true);
    for (const twin of project.layers.filter((l) => l.data === layer.data)) {
      const { uid, name, style, visible, opacity, expanded } = twin, fresh = Object.assign(loaded.duplicate(), { uid, name, style, visible, opacity, expanded });
      if (lookKey(twin) === first) notes.push(...applyLook(fresh, found).notes);                       // まだ見た目を変えていなければ、同じ名前のスタイルファイルを使う
      project.replace(twin, fresh);
      added.push(fresh);
    }
  }
  if (isMoved) loader.showFirst(added);
  const { added: more, news } = await loader.run(lonely.filter(({ layer }) => !layer).map((item) => ({ job: jobOf(item), place: item.place, known: true })), { quiet: true }), all = [...added, ...more], { kind, lines, actions } = gather(news);
  if (lacking.length) lines.push(`${lacking.join('、')} の .dbf・.prj は、このフォルダにありません`);
  if (all.length) {
    notify(lacking.length ? 'warning' : kind, `フォルダ「${folder.name}」から読み込みました`, [...lines, ...new Set(notes), '次からは、このフォルダの .shp や .tif を1つ開くだけで、付属のファイルも読み込みます'], [...actions, ...loader.wayTo(all)]);
  } else if (lacking.length) notify('warning', '付属のファイルが見つかりません', lines);
  return all;
}
