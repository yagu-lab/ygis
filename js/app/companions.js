/** .shp や .tif が1つだけ渡されたとき、付属のファイル（.dbf・.prj・.tfw など）をそろえるための案内（loader.js で使う） */
import { folders } from '../io/folders.js';
import { askFolder } from '../ui/dialogs.js';

/**
 * 入っているフォルダを登録するか、1枚の小窓で尋ねる → true（登録した。付属のファイルは、folders.complete でそろう）、false（図形のみ開く）、null（やめる）
 * jobs：付属のファイルのない組（open-files.js の sortOut）、waiting：入っているフォルダは分かるが、読む許可がまだないもの（File → フォルダ）
 */
export async function offerFolder(jobs, waiting) {
  const known = jobs.map(({ file }) => waiting.get(file)).find(Boolean), group = known ? jobs.filter(({ file }) => waiting.get(file) === known) : jobs;      // 登録済みのフォルダのものがあれば、まず、それだけ
  for (let problem = ''; ;) {
    const answer = await askFolder(group, { folder: known?.name, problem });
    if (!answer) return answer;
    const handles = group.map(({ source }) => source.files[0].handle), folder = known ?? await folders.pick(handles[0]);
    if (known ? await folders.unlock(known) : await holdsAny(folder, handles)) {
      if (!known) await folders.add(folder);
      return true;
    }
    problem = folder && !known ? `選んだフォルダ「${folder.name}」の中に、${group[0].file.name} がありません。` : '';
  }
}

/** フォルダの中に、どれかのファイルが入っているか（フォルダを選ばなかったときは、いいえ） */
async function holdsAny(folder, handles) {
  for (const handle of handles) if (await folder?.resolve(handle)) return true;
  return false;
}
