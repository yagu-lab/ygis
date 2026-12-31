/**
 * 1つだけ渡された .shp や .tif の、付属のファイル（.dbf・.prj・.tfw など）をそろえる（loader.js で使う）。
 *  そろっていなかったもの lonely = [{ job, layer（なければ、位置が分からず、まだ加えていない）, folder（許可すれば、中を確かめられるフォルダ）, place, about, first（加えたときの見た目） }] は、Loader の run の結果。
 */
import { explain } from '../core/problem.js';
import { folders } from '../io/folders.js';
import { loadJob, sortOut, UNREADABLE } from '../io/open-files.js';
import { askFolder } from '../ui/dialogs.js';
import { notify } from '../ui/messages.js';
import { assumed, NO_TABLE, recrs } from './load-news.js';
import { applyLook, findLook } from './style-files.js';

/** 見た目が変わったかを、比べるためのもの */
export const lookKey = ({ style, opacity }) => JSON.stringify([style, opacity]);

/**
 * 入っているフォルダを登録（または許可）してもらい、付属のファイルもそろえて読み直す → 新しく加えたレイヤ。
 * guide：先に案内の小窓を出すか（出さないときは、お知らせのボタンから始める）
 */
export async function completeFolder(loader, lonely, guide) {
  if (!guide) return goWithout(loader, lonely);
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
    added.push(...await reload(loader, inside, folder));
    left = left.filter((item) => !inside.includes(item));
  }
  if (left.length) added.push(...await goWithout(loader, left));
  return added;
}

/** 登録しなかったとき：できるところまで読み込んで、あとからでも登録できることを知らせる → 新しく加えたレイヤ */
async function goWithout(loader, lonely) {
  const isShape = ({ job, layer }) => !layer && job.kind === 'shp', rest = lonely.filter((item) => !isShape(item));
  if (rest.length) remind(loader, rest);
  return (await loader.run(lonely.filter(isShape).map(({ job, place }) => ({ job, place, known: true })))).added;       // 位置の分からない .shp は、座標系を選んでもらう
}

function remind(loader, lonely) {
  const again = [lonely[0].folder ? 'フォルダを許可して読み込む…' : 'フォルダを登録して読み込む…', () => completeFolder(loader, lonely, true)];
  const hidden = lonely.filter(({ layer }) => !layer), shown = lonely.filter(({ layer }) => layer), names = (list) => list.map(({ job }) => job.file.name).join('、');
  if (hidden.length) notify('warning', `${names(hidden)} は、まだ表示していません`, '位置情報のファイル（.tfw など）が必要です。', [again]);
  if (!shown.length) return;
  const [{ layer, job }] = shown, text = shown.flatMap((item) => [item.about, item.layer.data.damage].filter(Boolean)), actions = [again];
  if (!job.parts.dbf) text.push(NO_TABLE);
  if (layer.data.crsAssumed) {
    text.push(assumed(layer));
    if (shown.length === 1) actions.push(recrs(layer, loader));
  }
  notify('info', `${names(shown)} は、図形だけを読み込みました`, text, actions);
}

/** フォルダの中から付属のファイルをそろえて、読み直す（表示済みのものは、名前・見た目・重ね順をそのままに入れ替える） → 新しく加えたレイヤ */
async function reload(loader, lonely, folder) {
  const { project } = loader, given = lonely.map(({ job }) => ({ handle: job.source.files[0].handle, file: job.file })), { entries } = await folders.complete(given);
  const { jobs } = await sortOut(entries), jobOf = ({ job }) => jobs.find(({ file }) => file === job.file), added = [], lacking = [], notes = [];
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
    const found = await findLook(whole, true);
    for (const twin of project.layers.filter((l) => l.data === layer.data)) {
      const { uid, name, style, visible, opacity, expanded } = twin, fresh = Object.assign(loaded.duplicate(), { uid, name, style, visible, opacity, expanded });
      if (lookKey(twin) === first) notes.push(...applyLook(fresh, found).notes);                       // まだ見た目を変えていなければ、同じ名前のスタイルファイルを使う
      project.replace(twin, fresh);
      added.push(fresh);
    }
  }
  if (added.some(({ extent }) => extent)) loader.showAdded(added);
  if (lacking.length) notify('warning', '付属のファイルが見つかりません', `フォルダ「${folder.name}」に、${lacking.join('、')} の .dbf・.prj がありません。`);
  const { added: more } = await loader.run(lonely.filter(({ layer }) => !layer).map((item) => ({ job: jobOf(item), place: item.place, known: true })));
  if (added.length || more.length) {
    notify('success', `フォルダ「${folder.name}」から読み込みました`, ['次からは、このフォルダの .shp や .tif を1つ開くだけで、付属のファイルも読み込みます。', ...new Set(notes)]);
  }
  return [...added, ...more];
}
