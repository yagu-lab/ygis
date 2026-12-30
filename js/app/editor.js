/**
 * レイヤの編集：編集するレイヤは、いつも1つだけ。変更はメモリの中で行い、「レイヤ保存」で初めてファイルに書く。
 *  知らせる出来事：'change'（編集の開始・終了、変更、スナップの切替）
 */
import { Emitter } from '../core/emitter.js';
import { getSetting, setSetting } from '../core/settings.js';
import { askAttributes, askField, askLeaveEdit, askNewLayer, askRemoveFields } from '../ui/edit-dialogs.js';
import { notify } from '../ui/messages.js';
import { createShapefile, saveLayer } from './save-layer.js';

export class Editor extends Emitter {
  layer = null;                        // 編集中のレイヤ
  snapping = getSetting('snapping', true);

  constructor(project, selection) {
    super();
    Object.assign(this, { project, selection });
    project.on('layers', () => {
      if (!this.layer || project.layers.includes(this.layer)) return;
      const twin = project.layers.find((l) => l.data === this.layer.data);      // 複製が残っていれば、そちらで続ける
      this.#set(twin ?? null);
    });
  }

  get dirty() { return !!this.layer?.data.dirty; }

  /** layer を編集中か（複製したレイヤは、データが同じなので、一緒に編集中になる） */
  isEditing(layer) { return !!this.layer && this.layer.data === layer?.data; }

  #set(layer) {
    this.layer = layer;
    this.emit('change');
  }

  start(layer) {
    this.#set(layer);
  }

  /** 保存していない変更があれば、どうするかを尋ねる → 続けてよいか */
  async settle() {
    if (!this.dirty) return true;
    const { layer } = this, answer = await askLeaveEdit(layer);
    if (answer === 'save') return this.save();
    if (answer !== 'discard') return false;
    layer.data.revert();
    this.#touch();
    return true;
  }

  /** 編集を終える → 終えられたか */
  async finish() {
    if (!await this.settle()) return false;
    this.#set(null);
    return true;
  }

  async save() {
    const saved = await saveLayer(this.layer, this.project.layers);
    if (saved) {
      this.project.emit('dirty');      // 別の所に保存すると、.ygis に記録するファイルの場所も変わる
      this.#touch();
    }
    return saved;
  }

  /** 新しいシェイプファイルを作って、レイヤに加える → { layer, editing（続けて編集するか） }（やめたら null） */
  async create() {
    const { project } = this, made = await askNewLayer({ epsg: project.epsg, create: async ({ editing, ...options }) => {
      const result = await createShapefile(options, project.layers);
      return result && { ...result, editing };
    } });
    if (made) project.add(made.layer);
    return made;
  }

  toggleSnapping() {
    this.snapping = !this.snapping;
    setSetting('snapping', this.snapping);
    this.emit('change');
  }

  // ---- 変更 ----

  #touch() {
    this.project.touch(this.layer.data);
    this.emit('change');
  }

  /**
   * 地物を書き換える・加える・消す（changes は FeatureSet.edit） → 加えた地物。label：「元に戻す」に出す名前
   * どの編集でも、終わったあとに選択（黄色）は残さない。選ぶのは「地物を選択」の役目（貼り付けだけは、続けて動かせるように、貼り付けたものを選ぶ。feature-clipboard.js）
   */
  apply(label, changes) {
    const added = this.layer.data.edit(label, changes);
    this.selection.clear();
    this.#touch();
    return added;
  }

  /** 描いた図形を加える（フィールドがあれば、属性を入力してもらう） */
  async add(shape) {
    const values = await this.askValues();
    if (values) this.apply('地物の追加', { add: [{ shape, values }] });
  }

  /** 新しい地物の属性を入力してもらう → 値の並び（キャンセルは null。フィールドがなければ、尋ねない）。initial：初めに入れておく値 */
  askValues(initial) { return this.layer.fields.length ? askAttributes(this.layer, initial) : []; }

  removeFeatures(features) {
    if (!features.length) return;
    this.apply('地物の削除', { remove: features });
    notify('info', `${features.length} 件の地物を削除しました`, '「元に戻す」で戻せます。');
  }

  /** column 番目のフィールドを書き換える。values：features と同じ並びの値 → 値の変わった数 */
  setValues(features, column, values) {
    const changed = features.map((feature, i) => [feature, values[i]]).filter(([feature, value]) => (feature.values[column] ?? null) !== value);
    if (!changed.length) return 0;
    this.layer.data.setValues(changed.map(([feature]) => feature), column, changed.map(([, value]) => value));
    this.#touch();
    return changed.length;
  }

  async addField() {
    const { fields, data } = this.layer, field = await askField(fields.map((f) => f.name), data.encoding);
    if (!field) return;
    data.addField(field);
    this.#touch();
  }

  async removeFields() {
    const columns = await askRemoveFields(this.layer.fields.map((f) => f.name));
    if (!columns?.length) return;
    this.layer.data.removeFields(columns);
    this.#touch();
  }

  undo() {
    this.layer.data.undo();
    this.#touch();
  }

  redo() {
    this.layer.data.redo();
    this.#touch();
  }
}
