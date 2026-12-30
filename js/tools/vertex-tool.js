/**
 * 頂点を編集する道具。先に地物を選んでおく必要はない：カーソルを近づけた地物が相手になり、辺が赤くなって、頂点（●）と、辺の真ん中（＋）が出る。
 *  ● をドラッグすると頂点が動き、＋ をドラッグするか、辺をダブルクリックすると頂点が増える。● をクリックして Delete、または右クリックで消せる。
 *  となり合う面が同じ辺を持つ所では、カーソルが入ってきた側の地物が、相手のまま残る。選択（黄色）は変えない。
 */
import { measureShape, QUICK_EFFORT } from '../analysis/measure.js';
import { crossesItself, distanceToLine, inBox, insidePolygon, linesOf, nearestOnLine } from '../core/geometry.js';
import { snapAt } from '../map/find-features.js';
import { GRIP_STYLE, markTarget, MIDDLE_STYLE, NODE_STYLE, SNAP_STYLE } from '../map/mark-styles.js';
import { summaryRows } from '../ui/measure-rows.js';
import { openMenu } from '../ui/menu.js';
import { notify } from '../ui/messages.js';

const GRIP_PX = 11;                  // つかめる範囲と、地物に近づいたとみなす範囲
const TIE_PX = 1;                    // 近さの違いがこれより小さければ、同じ近さとみなす
const MIDDLE_LIMIT = 2000;           // 頂点がこれより多い地物では、真ん中の ＋ を出さない

const middleOf = ([ax, ay], [bx, by]) => [(ax + bx) / 2, (ay + by) / 2];
/** つかめる線の一覧（点の図形では、点の並びを1本の線とみなす） */
const linesIn = (geometry, shape) => (geometry === 'point' ? [shape] : linesOf(geometry, shape));
/** 辺の真ん中の ＋ を出すか */
const hasMiddles = (geometry, lines) => geometry !== 'point' && lines.reduce((sum, line) => sum + line.length, 0) <= MIDDLE_LIMIT;

/** 図形を、線ごとに書き換える。change(線) は、変えない線ならそのまま返す */
function mapLines(geometry, shape, change) {
  if (geometry === 'point') return change(shape);
  return geometry === 'line' ? shape.map(change) : shape.map((polygon) => polygon.map(change));
}

export class VertexTool {
  #hover = null;                     // カーソルの下のもの { feature, line, index, point, middle }（つかめるものがなければ feature だけ）
  #chosen = null;                    // クリックして選んだ頂点 { feature, point（座標の配列そのもの） }
  #held = null;                      // つかんでいるもの { feature, line, index, insert, original, point（いまの位置）, shape（いまの図形） }
  #rows = [];

  hint = '●・＋ をドラッグ：頂点を移動・追加　右クリック：削除　Esc：終わる　';

  /** context = { project, view, editor, results, tools } */
  constructor(context) { Object.assign(this, context); }

  get cursor() { return this.#held ? 'grabbing' : this.#hover?.point ? 'grab' : ''; }
  get geometry() { return this.editor.layer.geometry; }

  start() {
    const watch = ['data', 'crs'].map((type) => this.project.on(type, () => this.#refresh()));
    this.#stopWatching = () => watch.forEach((stop) => stop());
    this.#draw();
  }

  stop() {
    this.#stopWatching();
    this.#hover = this.#chosen = this.#held = null;
    this.#rows = [];
    markTarget(this.view, null);
    for (const name of ['vertices', 'middles', 'grip', 'snap']) this.view.mark(name, null);
  }

  #stopWatching = () => {};

  /** 図形が変わったあとの整え：カーソルの下の地物は、辺だけを示し直す（つかめるものは、次にカーソルが動いたときに探す） */
  #refresh() {
    const alive = (feature) => this.editor.layer.features.includes(feature) && !!feature.shape;
    this.#hover = this.#hover && alive(this.#hover.feature) ? { feature: this.#hover.feature } : null;
    if (this.#chosen && !(alive(this.#chosen.feature) && this.#lineOf(this.#chosen))) this.#chosen = null;
    this.#draw();
  }

  /** 選んだ頂点のある線 */
  #lineOf({ feature, point }) { return linesIn(this.geometry, feature.shape).find((line) => line.includes(point)); }

  /** 画面の点の近くのもの（#hover と同じ形）。頂点 → 辺の真ん中 → 辺 → 面の中 の順に探す。何もなければ null */
  #find(at) {
    const place = at && this.view.pickGround(at.px, at.py);
    if (!place) return null;
    const { geometry } = this, spot = [place.e, place.n], px = this.view.metersPerPixelAt(place), reach = GRIP_PX * px;
    const near = this.editor.layer.features.filter(({ shape, box }) => shape && inBox(spot, box, reach)).map((feature) => ({ feature, lines: linesIn(geometry, feature.shape) }));
    const farness = ([x, y]) => Math.hypot(x - spot[0], y - spot[1]);
    /** 一番近いもの。いまの相手の地物にも、同じくらい近いものがあれば、そちら。reach より遠いものは、相手にしない */
    const nearest = (candidates, limit = reach) => {
      const best = candidates.reduce((a, b) => (b.distance < a.distance ? b : a), { distance: Infinity });
      if (best.distance > limit) return null;
      const { distance, ...found } = candidates.find((each) => each.feature === this.#hover?.feature && each.distance <= best.distance + TIE_PX * px) ?? best;
      return found;
    };
    const vertex = nearest(near.flatMap(({ feature, lines }) => lines.flatMap((line) => line.map((point, index) => ({ feature, line, index, point, distance: farness(point) })))));
    if (vertex || geometry === 'point') return vertex;
    const middle = nearest(near.filter(({ lines }) => hasMiddles(geometry, lines)).flatMap(({ feature, lines }) => lines.flatMap((line) => line.slice(1).map((end, index) => {
      const point = middleOf(line[index], end);
      return { feature, line, index, point, middle: true, distance: farness(point) };
    }))));
    if (middle) return middle;
    const edges = near.map(({ feature, lines }) => ({ feature, distance: Math.min(...lines.map((line) => distanceToLine(spot, line))) })), edge = nearest(edges);
    if (edge || geometry === 'line') return edge;
    const around = edges.filter(({ feature: { shape } }) => shape.some((polygon) => insidePolygon(spot, polygon)));
    return around.some(({ feature }) => feature === this.#hover?.feature) ? { feature: this.#hover.feature } : nearest(around, Infinity);
  }

  move(at, ev) {
    if (!at && ev?.pointerType === 'touch') return;          // 指で触れたときは、離したあとも、相手の地物を示しておく
    this.#aim(this.#find(at));
  }

  /** カーソルの下のものを変える */
  #aim(found) {
    const before = this.#hover;
    this.#hover = found;
    if (before?.feature !== found?.feature) this.#draw(); else if (before?.point !== found?.point) this.#drawGrip();
  }

  grab(at) {
    const found = this.#find(at);
    this.#aim(found);
    if (!found?.point) return false;
    this.#held = { feature: found.feature, line: found.line, index: found.index, insert: !!found.middle, original: found.point };
    return true;
  }

  drag(at) {
    const place = this.view.pickGround(at.px, at.py), held = this.#held;
    if (!place || !held) return;
    const snap = this.editor.snapping ? snapAt(this.view, this.project.layers, place, { skip: held.original }) : null;
    held.point = snap?.point ?? [place.e, place.n];
    held.shape = this.#moved(held);
    this.#rows = summaryRows(measureShape(this.geometry, held.shape, this.project.terrain, this.results.settings.span, QUICK_EFFORT));
    this.#draw();
    this.view.mark('snap', snap && { geometry: 'point', features: [{ shape: [snap.point] }], style: SNAP_STYLE });
  }

  /** 離した所に頂点を置く。done が false なら、つかむ前に戻す */
  drop(done) {
    const held = this.#held;
    if (!held) return;
    this.#held = null;
    this.#rows = [];
    this.view.mark('snap', null);
    if (done && held.shape) this.#commit(held.feature, held.shape, held.insert ? '頂点の追加' : '頂点の移動'); else this.#draw();
  }

  /** つかんでいる頂点を動かした（insert なら加えた）図形 */
  #moved({ feature, line, index, insert, point }) {
    return mapLines(this.geometry, feature.shape, (each) => {
      if (each !== line) return each;
      if (insert) return each.toSpliced(index + 1, 0, point);
      const closing = this.geometry === 'polygon' && (index === 0 || index === each.length - 1);       // 輪の始点と終点は、いつも同じ点
      return closing ? [point, ...each.slice(1, -1), point] : each.with(index, point);
    });
  }

  #commit(feature, shape, label) {
    this.#chosen = null;
    if (this.geometry === 'polygon' && shape.flat().some(crossesItself)) {
      notify('warning', '線が交差するため、元に戻しました');
      this.#draw();
      return;
    }
    this.editor.apply(label, { shapes: [[feature, shape]] });
  }

  /** 頂点の上なら、消すために選ぶ。それ以外なら、選ぶのをやめる */
  click(at) {
    const found = this.#find(at);
    this.#chosen = found?.point && !found.middle ? { feature: found.feature, point: found.point } : null;
    this.#hover = found;
    this.#draw();
  }

  /** 辺の上に頂点を加える */
  double(at) {
    const found = this.#find(at);
    if (this.geometry === 'point' || !found || (found.point && !found.middle)) return;
    const { feature } = found, { e, n } = this.view.pickGround(at.px, at.py);
    const best = linesOf(this.geometry, feature.shape).map((line) => ({ line, ...nearestOnLine([e, n], line) })).reduce((a, b) => (b.distance < a.distance ? b : a));
    if (best.distance > this.#reachAt(at)) return;
    this.#commit(feature, this.#moved({ feature, line: best.line, index: best.index, insert: true, point: best.point }), '頂点の追加');
  }

  #reachAt({ px, py }) { return this.view.metersPerPixelAt(this.view.pickGround(px, py)) * GRIP_PX; }

  menu(at) {
    const found = this.#find(at);
    if (!found?.point || found.middle) return;
    this.#chosen = { feature: found.feature, point: found.point };
    this.#draw();
    const box = this.view.canvas.getBoundingClientRect();
    openMenu([{ label: '頂点を削除', icon: 'trash', key: 'Delete', run: () => this.#removeChosen() }], box.left + at.px, box.top + at.py);
  }

  key(ev) {
    if (this.#held) return true;                             // つかんでいる間は、ほかの操作を受け付けない
    if (ev.key !== 'Delete' && ev.key !== 'Backspace') return false;
    if (this.#chosen) this.#removeChosen();
    else notify('info', '削除する頂点（●）を、クリックで選んでください');
    return true;
  }

  /** つかんでいる途中なら、つかむ前に戻す。頂点を選んでいれば、選ぶのをやめる */
  escape() {
    if (this.#held) { this.drop(false); return true; }
    if (!this.#chosen) return false;
    this.#chosen = null;
    this.#draw();
    return true;
  }

  #removeChosen() {
    const { geometry } = this, { feature, point } = this.#chosen, line = this.#lineOf(this.#chosen);
    const least = { point: 1, line: 2, polygon: 4 }[geometry];          // 面の輪は、始点と終点を合わせて4点から
    if (line.length <= least) {
      notify('warning', 'これ以上、頂点を減らせません', '地物ごと削除するときは、「選択地物を削除」を使ってください。');
      return;
    }
    const index = line.indexOf(point);
    const rest = geometry === 'polygon' && (index === 0 || index === line.length - 1) ? [...line.slice(1, -1), line[1]] : line.toSpliced(index, 1);
    this.#commit(feature, mapLines(geometry, feature.shape, (each) => (each === line ? rest : each)), '頂点の削除');
  }

  // ---- 表示 ----

  /** 相手の地物：カーソルの下のものと、選んだ頂点のあるもの。つかんでいる間は、つかんでいるものだけ */
  get #shapes() {
    if (this.#held) return [this.#held.shape ?? this.#held.feature.shape];
    return [...new Set([this.#hover?.feature, this.#chosen?.feature])].filter(Boolean).map(({ shape }) => shape);
  }

  #dots(name, lists, style) { this.view.mark(name, lists.length ? { geometry: 'point', features: lists.map((shape) => ({ shape })), style } : null); }

  #draw() {
    const { geometry } = this, shapes = this.#shapes, groups = shapes.map((shape) => linesIn(geometry, shape));
    markTarget(this.view, this.editor.layer, shapes);
    this.#dots('middles', this.#held ? [] : groups.filter((lines) => hasMiddles(geometry, lines)).flat().map((line) => line.slice(1).map((end, i) => middleOf(line[i], end))), MIDDLE_STYLE);
    this.#dots('vertices', groups.flat(), NODE_STYLE);
    this.#drawGrip();
    this.tools.refresh();
  }

  /** つかめる頂点・＋ に重なった印と、選んだ頂点の印（点の図形は、相手の地物を示す赤い丸があるので、選んだものだけ） */
  #drawGrip() {
    const own = this.#held ? this.#held.point ?? this.#held.original : this.#hover?.point;
    const points = [...new Set([this.geometry === 'point' ? null : own, this.#held ? null : this.#chosen?.point].filter(Boolean))];
    this.#dots('grip', points.map((point) => [point]), GRIP_STYLE);
    this.view.canvas.style.cursor = this.cursor;
  }

  card() {
    return {
      title: '頂点ツール', rows: this.#rows,
      note: this.#hover || this.#chosen ? '' : '地物に近づけると、頂点（●）が出ます。',
      buttons: [{ label: '頂点を削除', run: () => this.#removeChosen(), disabled: !this.#chosen }],
    };
  }
}
