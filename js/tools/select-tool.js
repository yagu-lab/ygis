/** 地図の基本の道具：手のひら（移動。ほかの道具を持っていないときの道具）・地物を選択・地物情報・拡大と縮小 */
import { featuresAt, featuresIn } from '../map/find-features.js';
import { RubberBand } from './rubber-band.js';

const BOX = { cursor: 'crosshair', least: 5 };           // 囲んだとみなす、四角の大きさ px
const STEP = 2;                                           // 「拡大」「縮小」のクリック1回の倍率

/** 選んでいる地物を、すべて外す → 外すものがあったか */
function unselect(selection) {
  const { size } = selection.features;
  selection.clear();
  return size > 0;
}

/** 手のひら：ドラッグで地図を動かす。クリックしても、地物は選ばない（選ぶのは「地物を選択」の役目） */
export class PanTool {
  cursor = 'grab';
  hint = '';

  /** context = { selection } */
  constructor({ selection }) { this.selection = selection; }

  escape() { return unselect(this.selection); }
}

/** 地物を選択：クリックで1つ、ドラッグで囲んでまとめて選ぶ（2D のとき）。囲んで選ぶのは、レイヤパネルで選んでいるレイヤ */
export class SelectTool {
  cursor = BOX.cursor;

  /** context = { project, view, selection, editor } */
  constructor(context) { Object.assign(this, context, { band: new RubberBand(context.view) }); }

  get hint() { return this.view.is3d ? 'クリック：地物を選ぶ（Shift で追加）　Esc：終わる　' : 'クリック・ドラッグで囲む：地物を選ぶ（Shift で追加）　Esc：終わる　'; }

  /** 選べるレイヤ。編集中は、そのレイヤだけ */
  get layers() { return this.editor.layer ? [this.editor.layer] : this.project.layers; }

  click(at, ev) {
    const [hit] = featuresAt(this.view, this.layers, at);
    const adding = ev.shiftKey || ev.ctrlKey || ev.metaKey;
    if (adding && hit) this.selection.toggle(hit.layer, hit.feature);
    else if (!adding) this.selection.set(hit?.layer ?? null, hit ? [hit.feature] : []);
  }

  stop() { this.band.cancel(); }
  escape() { return this.band.cancel() || unselect(this.selection); }
  grab(at) { return this.band.start(at); }
  drag(at) { this.band.move(at); }

  drop(done, ev) {
    const box = this.band.end(done && BOX.least);
    if (!box) return;
    const { project, selection } = this, layer = this.editor.layer ?? (project.selected?.type === 'vector' ? project.selected : project.layers.find((l) => l.type === 'vector' && l.shown));
    if (!layer) return;
    const found = featuresIn(layer, box), adding = ev.shiftKey && selection.layer?.data === layer.data;
    selection.set(layer, adding ? [...new Set([...selection.features, ...found])] : found);
  }
}

/** 地物情報：クリックした地物の計測結果と属性を見る。見るだけで、選択は変えない（見ている地物は、赤く示す。map/mark-styles.js） */
export class IdentifyTool {
  cursor = 'help';
  hint = 'クリック：地物の計測と属性を見る（選択は変わりません）　Esc：終わる　';

  /** context = { project, view, results（結果を見せるもの。js/ui/results.js） } */
  constructor(context) { Object.assign(this, context); }

  /** 地物がないときは、見えている所（木の上なら、その木）の値を見せる */
  click(at) { this.results.show(featuresAt(this.view, this.project.layers, at), this.view.pick(at.px, at.py)); }
}

/** 拡大・縮小：クリックした所を中心に1段、ドラッグで囲むと、その範囲に合わせる（2D のとき） */
export class ZoomTool {
  /** context = { view }、out：縮小か */
  constructor({ view }, out) {
    Object.assign(this, { view, out, cursor: out ? 'zoom-out' : 'zoom-in', band: new RubberBand(view) });
  }

  get hint() { return `クリック：${this.out ? '縮小' : '拡大'}${this.view.is3d ? '' : `　ドラッグで囲む：${this.out ? 'いまの画面を、その枠に収める' : 'その範囲を画面いっぱいに'}`}　Esc：終わる　`; }

  stop() { this.band.cancel(); }
  escape() { return this.band.cancel(); }
  click({ px, py }) { this.view.zoomAt(px, py, this.out ? STEP : 1 / STEP); }
  grab(at) { return this.band.start(at); }
  drag(at) { this.band.move(at); }

  drop(done) {
    const { view } = this, box = this.band.end(done && BOX.least);
    if (!box) return;
    if (!this.out) { view.zoomTo(box, { least: 1 }); return; }
    const [west, south, east, north] = view.viewExtent(), e = (box[0] + box[2]) / 2, n = (box[1] + box[3]) / 2;
    const factor = Math.min(20, Math.max((east - west) / (box[2] - box[0]), (north - south) / (box[3] - box[1]))), x = (east - west) / 2 * factor, y = (north - south) / 2 * factor;
    view.zoomTo([e - x, n - y, e + x, n + y]);
  }
}
