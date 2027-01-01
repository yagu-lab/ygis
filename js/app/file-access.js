/** 覚えている参照から元のファイルを開くための、読む許可（session.js で使う）。登録したフォルダの中のファイルは、フォルダの1回だけで済ませる */
import { folders } from '../io/folders.js';
import { askFiles, askPermission } from '../ui/dialogs.js';

const READ = { mode: 'read' };

/** 続けて尋ねるとき、前の確認から時間がたつと、ブラウザが断ることがある（そのときは、もう一度、小窓から尋ね直す） */
const request = (handle) => handle.requestPermission(READ).catch(() => 'prompt');

/** まだ許可をもらっていないもの（許可のあるフォルダの中にあれば、もらったのと同じ。folders.reach で読める） */
async function waitingIn(handles) {
  const waits = await Promise.all(handles.map(async (handle) => await handle.queryPermission(READ) === 'prompt' && !(await folders.locate(handle))?.isOpen));
  return handles.filter((_, i) => waits[i]);
}

/** 1つのファイル（.ygis）を読む許可を求める → もらえたか。人が押した直後に呼ぶ */
export async function allowFile(handle) {
  if (!(await waitingIn([handle])).length) return true;
  const { roots: [folder] } = await folders.cover([handle]);
  return folder ? folders.unlock(folder) : await request(handle) === 'granted';
}

/** 元のファイルをまとめて読む許可を求める。もらえなかったものは、そのまま（データソースの修復で、選び直してもらう） */
export async function allowFiles(handles) {
  for (let problem = ''; ;) {
    const waiting = await waitingIn(handles);
    if (!waiting.length) return;
    const { roots, loose } = await folders.cover(waiting), names = loose.map(({ name }) => name);
    if (!roots.length && loose.length > 1) {
      const answer = await askFiles(names, problem);
      if (!answer) return;
      if (answer === 'folder') { problem = await registerFor(loose); continue; }
      for (const handle of loose) await request(handle);
    } else {
      const single = loose.length === 1;                     // 1つだけなら、フォルダと一緒に尋ねる
      if (!await askPermission([...roots.map(({ name }) => `📁 ${name}`), ...(single ? names : [])])) return;
      for (const folder of roots) await folders.unlock(folder).catch(() => false);
      if (single) await request(loose[0]);
    }
    if ((await waitingIn(waiting)).length === waiting.length) return;      // 1つも進まなければ、あきらめて修復に回す
  }
}

/** フォルダを選んで登録してもらう（中に、どれかのファイルがあるとき）。選べば、その下のファイルは、すべて読めるようになる → まだ残っているときの説明 */
async function registerFor(handles) {
  const folder = await folders.pick(handles[0]);
  if (!folder) return '';
  const inside = await folders.inside(folder, handles), rest = handles.length - inside.length;
  if (inside.length) await folders.add(folder);
  return rest ? `選んだフォルダ「${folder.name}」の中にないファイルが、${rest} 件あります。` : '';
}
