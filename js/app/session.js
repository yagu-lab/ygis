/** プロジェクト（.ygis）の新規・開く・保存と、元ファイルが見つからないときの修復。'change'：名前・未保存の印が変わった */
import { Emitter } from '../core/emitter.js';
import { explain } from '../core/problem.js';
import { getSetting, setSetting } from '../core/settings.js';
import { folders } from '../io/folders.js';
import { findHandle, keepHandle } from '../io/handle-store.js';
import { pickFiles, pickFromFolder, sortOut, UNREADABLE } from '../io/open-files.js';
import { decodeProject, encodeProject, restoreNode } from '../io/project-file.js';
import { chooseTarget, savedName, writeTarget } from '../io/save-file.js';
import { askPermission, askRepair, askSave } from '../ui/dialogs.js';
import { notify } from '../ui/messages.js';
import { fetchSample } from './open-samples.js';

const RECENT = 'recent';                 // 前回のプロジェクトを覚えておく名前
const EXTENSION = '.ygis';

export class Session extends Emitter {
  dirty = false;
  #target = null;                        // 開いている .ygis { name, handle }

  /** measuring：計測の設定（余裕率など）を持つ部品、editor：レイヤの編集、book：印刷レイアウトの束 */
  constructor({ project, view, loader, measuring, editor, book }) {
    super();
    Object.assign(this, { project, view, loader, measuring, editor, book });
    project.on('dirty', () => this.#mark(true));
    measuring.on('settings', () => this.#mark(true));
    book.on('edited', () => this.#mark(true));
    // 更新ボタンや、ブラウザを閉じる操作で、うっかり作業が消えないように、ブラウザの確認を出してもらう
    window.addEventListener('beforeunload', (ev) => {
      if (!project.layers.length && !editor.dirty) return;
      ev.preventDefault();
      ev.returnValue = true;                                   // preventDefault だけでは確認を出さないブラウザ用
    });
  }

  get name() { return this.#target?.name.replace(/\.ygis$/i, '') ?? '無題のプロジェクト'; }
  get missing() { return this.project.layers.filter((l) => l.type === 'missing'); }
  get recentName() { return getSetting(RECENT, null); }

  #mark(dirty) {
    this.dirty = dirty && this.project.layers.length > 0;
    this.emit('change');
  }

  #setTarget(target) {
    this.#target = target;
    if (target?.handle) {
      keepHandle(RECENT, target.handle);
      setSetting(RECENT, target.name);
    }
    this.#mark(false);
  }

  /** 保存していない変更（レイヤの編集と、プロジェクト）があれば、どうするかを尋ねる → 続けてよいか */
  async #settle() {
    if (!await this.editor.finish()) return false;
    if (!this.dirty) return true;
    const answer = await askSave();
    return answer === 'save' ? this.save() : answer === 'discard';
  }

  async create() {
    if (!await this.#settle()) return;
    this.project.reset();
    this.book.restore([]);
    this.#setTarget(null);
  }

  // ---- 保存 ----

  /** 保存する → 保存できたか。asNew：保存先を選び直す */
  async save(asNew = false) {
    try {
      const target = !asNew && this.#target?.handle ? this.#target : await chooseTarget(this.name, 'YGIS プロジェクト', EXTENSION);
      if (!target) return false;
      if (await target.handle?.requestPermission?.({ mode: 'readwrite' }) === 'denied') {
        notify('warning', '保存できませんでした', 'ファイルへの書き込みが許可されていません。');
        return false;
      }
      await writeTarget(target, new Blob([encodeProject(this.project, this.view, this.measuring.settings, this.book.encode())], { type: 'application/json' }));
      this.#setTarget(target);
      const { layer, dirty } = this.editor;                       // レイヤの編集内容は、プロジェクトの保存では保存されない
      notify(dirty ? 'info' : 'success', 'プロジェクトを保存しました', [savedName(target), dirty && `「${layer.name}」の編集は、まだ保存していません。「レイヤ保存」で、シェイプファイルに保存されます。`]);
      return true;
    } catch (error) {
      notify('error', 'プロジェクトを保存できませんでした', explain(error));
      return false;
    }
  }

  // ---- 開く ----

  async openRecent() {
    const handle = await findHandle(RECENT);
    try {
      if (!handle || await handle.requestPermission({ mode: 'read' }) !== 'granted') return;
      await this.loader.open([{ file: await handle.getFile(), handle }]);
    } catch (error) {
      notify('error', `${this.recentName} を開けませんでした`, explain(error));
    }
  }

  /** .ygis を開く。extras：一緒に受け取ったファイル（元ファイルの候補） */
  async open({ file, handle }, extras = []) {
    if (!await this.#settle()) return;
    let data;
    try {
      data = decodeProject(await file.text());
    } catch (error) {
      notify('error', `${file.name} を開けませんでした`, explain(error, UNREADABLE));
      return;
    }
    const { project, view, loader } = this;
    project.reset(data.epsg, data.layers.map(restoreNode));
    this.book.restore(data.layouts);
    this.measuring.restore(data.settings);
    this.#setTarget({ name: file.name, handle });
    if (data.view) view.setState(data.view);
    await loader.run(await this.#findSources());
    if (extras.length) await loader.repair(extras);
    if (data.view) view.setState(data.view); else view.zoomToAll();
    this.#mark(false);
    const notes = [
      data.lost > 0 && `${data.lost} 件のレイヤは、記録が壊れているため開けませんでした。`,
      data.newGround?.length > 0 && `「${data.newGround.join('」「')}」も、3D と計測に使う地面になります（Ver.0.33 からの変更）。使わないものは、「種類」を OTHER にしてください。`,
    ].filter(Boolean), isWhole = !this.missing.length;
    if (!isWhole) await this.repair(data.view);
    if (isWhole || notes.length) notify(data.lost ? 'warning' : notes.length ? 'info' : 'success', 'プロジェクトを開きました', [this.name, ...notes]);
  }

  /** 覚えている参照から元ファイルを開き、読み込む組にする */
  async #findSources() {
    const { project } = this, found = new Map();             // 同じファイルを使うレイヤは、1度の読み込みにまとめる
    for (const layer of this.missing) {
      const { files, url, entry = '' } = layer.saved.source, key = url ?? `${files.map((f) => f.ref ?? '')}/${entry}`;
      if (found.has(key)) { found.get(key).targets.push(layer); continue; }
      const handles = url ? [] : (await Promise.all(files.map(async ({ ref }) => ({ ref, handle: await findHandle(ref) })))).filter((f) => f.handle);
      if (url || handles.length) found.set(key, { targets: [layer], handles, url, entry });
      else project.setDisplay(layer, { reason: 'この端末では、ファイルの場所が分かりません' });
    }
    await this.#requestPermissions([...found.values()].flatMap((f) => f.handles.map((item) => item.handle)));

    const tasks = [];
    for (const { targets, handles, url, entry } of found.values()) {
      const failed = (reason) => targets.forEach((target) => project.setDisplay(target, { reason }));
      try {
        const entries = url ? await fetchSample(url) : await Promise.all(handles.map(async ({ ref, handle }) => ({ ref, handle, file: await handle.getFile() })));
        const { jobs, broken } = await sortOut(entries), job = jobs.find((j) => (j.source.entry ?? '') === entry);
        if (job) tasks.push({ job, targets }); else failed(broken[0]?.[1] ?? 'ファイルの中身が変わっています');
      } catch (error) {
        failed(explain(error));
      }
    }
    return tasks;
  }

  /** まだ許可されていない参照について、開く許可を求める */
  async #requestPermissions(handles) {
    for (let before = Infinity; ;) {
      const states = await Promise.all(handles.map((handle) => handle.queryPermission({ mode: 'read' })));
      const waiting = handles.filter((_, i) => states[i] === 'prompt');
      if (!waiting.length || waiting.length >= before) return;        // 1つも進まなければ、あきらめて修復に回す
      before = waiting.length;
      if (!await askPermission(waiting.map((handle) => handle.name))) return;
      for (const handle of waiting) await handle.requestPermission({ mode: 'read' }).catch(() => null);
    }
  }

  // ---- 修復 ----

  /** 見つからないファイルを、フォルダやファイルを選んでもらって探す。state：直ったあとに戻す視点 */
  async repair(state) {
    while (this.missing.length) {
      const choice = await askRepair(this.missing);
      if (!choice) return;
      const names = this.missing.flatMap((l) => l.saved.source.files.map((f) => f.name));
      const entries = choice === 'folder' ? await pickFromFolder(names, (folder) => folders.visit(folder)) : await pickFiles();
      if (!entries || (choice === 'files' && !entries.length)) continue;
      const count = await this.loader.repair(entries);
      this.loader.reportRepair(count);
      if (!count) notify('warning', '見つかりませんでした', '同じ名前のファイルがありません。名前が変わっているときは、「ファイルを選び直す…」を使ってください。');
      else if (state) this.view.setState(state);
    }
  }
}
