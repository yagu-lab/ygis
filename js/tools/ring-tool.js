/** リングを削除する道具：ポリゴンの穴（リング）の中をクリックすると、穴がふさがる。カーソルを穴に近づけると、その穴の辺が赤くなる */
import { distanceToLine, inBox, insidePolygon, insideRing, signedArea } from '../core/geometry.js';
import { markTarget } from '../map/mark-styles.js';
import { notify } from '../ui/messages.js';

const REACH_PX = 8;                  // 穴の外からでも、辺にこれだけ近づけば、その穴とみなす

export class RemoveRingTool {
  hint = '穴（リング）の中をクリック：ふさぐ　Esc：終わる　';
  #hole = null;                      // カーソルの下の穴 { feature, ring }

  /** context = { project, view, editor, tools, digitizing } */
  constructor(context) { Object.assign(this, context); }

  get cursor() { return this.#hole ? 'pointer' : 'grab'; }

  start() { this.#stopWatching = this.project.on('data', () => this.#aim(null)); }

  stop() {
    this.#stopWatching();
    this.#aim(null);
  }

  #stopWatching = () => {};

  /** 相手の穴を変える */
  #aim(hole) {
    if (hole?.ring === this.#hole?.ring) return;
    this.#hole = hole;
    markTarget(this.view, this.editor.layer, hole ? [[[hole.ring]]] : []);
    this.view.canvas.style.cursor = this.cursor;
  }

  /** 画面の点が入っている穴（いくつもあれば、一番小さいもの）。なければ、辺のすぐ近くの穴 */
  #find(at) {
    const point = at && this.view.pickGround(at.px, at.py);
    if (!point) return null;
    const spot = [point.e, point.n], reach = this.view.metersPerPixelAt(point) * REACH_PX, inside = [], near = [];
    for (const feature of this.editor.layer.features) {
      const { shape, box } = feature;
      if (!shape || !inBox(spot, box, reach)) continue;
      const isIsland = shape.some((polygon) => insidePolygon(spot, polygon));             // 穴の中の島（同じ地物の、別の面）の上か、面の上
      for (const ring of shape.flatMap(([, ...holes]) => holes)) {
        if (!isIsland && insideRing(spot, ring)) { inside.push({ feature, ring, size: Math.abs(signedArea(ring)) }); continue; }
        const distance = distanceToLine(spot, ring);
        if (distance <= reach) near.push({ feature, ring, size: distance });
      }
    }
    return (inside.length ? inside : near).sort((a, b) => a.size - b.size)[0] ?? null;
  }

  move(at) { this.#aim(this.#find(at)); }

  click(at) {
    const hole = this.#find(at);
    if (hole) this.digitizing.removeRing(hole);
    else notify('info', 'ここには、穴（リング）がありません');
  }

  card() { return { title: 'リングを削除', rows: [], buttons: [] }; }
}
