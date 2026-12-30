/** 高度なデジタイズ：編集中の地物の、くり抜き（リング）・分割・結合。形の計算は core/topology.js。どれも、1つの操作として「元に戻す」で戻せ、終わったあとに選択は残らない（editor.js の apply） */
import { boxesMeet, growBox, inBox, insidePolygon, signedArea } from '../core/geometry.js';
import { closeHole, joinLines, punchPolygon, splitLine, splitPolygon, TOUCH, unitePolygons } from '../core/topology.js';
import { askMerge } from '../ui/edit-dialogs.js';
import { notify } from '../ui/messages.js';

const lengthOf = (line) => line.reduce((sum, [x, y], i) => sum + (i ? Math.hypot(x - line[i - 1][0], y - line[i - 1][1]) : 0), 0);
const areaOf = ([outer, ...holes]) => Math.abs(signedArea(outer)) - holes.reduce((sum, hole) => sum + Math.abs(signedArea(hole)), 0);
/** 図形の部分（線なら1本、面なら1枚）の大きさ */
const sizeOf = { line: lengthOf, polygon: areaOf };

const WORDS = { line: 'ライン', polygon: 'ポリゴン' };
const PREVIEW_LIMIT = 3000;            // 線の掛かる地物の頂点がこれより多いときは、描いている間の、切れる地物の印を省く（動きが重くならないように）

export class Digitizing {
  constructor(editor, selection) { Object.assign(this, { editor, selection }); }

  /** 編集中のレイヤで、「地物を選択」で選んである地物 */
  get chosen() { return this.selection.layer?.data === this.editor.layer?.data ? [...this.selection.features] : []; }

  /** 形を変える相手になる地物（選んであるものが先） */
  get #targets() {
    const { chosen } = this, picked = new Set(chosen);
    return [...chosen, ...this.editor.layer.features.filter((f) => !picked.has(f))].filter(({ shape }) => shape);
  }

  /** 地点 [x, y] を含むポリゴン（くり抜く相手） → 地物の一覧（1つか、空） */
  polygonAt(point) { return this.#targets.filter(({ shape, box }) => inBox(point, box) && shape.some((polygon) => insidePolygon(point, polygon))).slice(0, 1); }

  /** 描いた輪で、ポリゴンをくり抜く → { feature, shape（くり抜いたあとの図形）, hole（くり抜いた所の図形） }。作れなければ、理由を知らせて null */
  #punch([[ring]]) {
    for (const feature of this.#targets) {
      for (const polygon of feature.shape) {
        const punched = punchPolygon(polygon, ring);
        if (punched) return { feature, shape: feature.shape.flatMap((each) => (each === polygon ? punched.rest : [each])), hole: punched.hole };
      }
    }
    notify('warning', 'リングを作れません', '1つのポリゴンの内側に、もとの穴に掛からないように描いてください。');
    return null;
  }

  /** リングを追加：くり抜いて、穴にする → できたか */
  addRing(shape) {
    const punched = this.#punch(shape);
    if (punched) this.editor.apply('リングの追加', { shapes: [[punched.feature, punched.shape]] });
    return !!punched;
  }

  /** リングを充填：くり抜いた所に、新しいポリゴンを作る（属性は、もとのポリゴンの値を入れておいて、直してもらう） → 作れる形か */
  fillRing(shape) {
    const punched = this.#punch(shape);
    if (punched) this.#fill(punched);
    return !!punched;
  }

  async #fill({ feature, shape, hole }) {
    const values = await this.editor.askValues(feature.values);
    if (values) this.editor.apply('リングの充填', { shapes: [[feature, shape]], add: [{ shape: hole, values }] });
  }

  /** リングを削除：穴 ring をふさぐ */
  removeRing({ feature, ring }) { this.editor.apply('リングの削除', { shapes: [[feature, closeHole(feature.shape, ring)]] }); }

  /** 線 cutter に掛かるかもしれない地物（範囲だけで見る） */
  #nearby(cutter) {
    const reach = growBox(cutter);
    return this.#targets.filter(({ box }) => boxesMeet(box, reach, TOUCH));
  }

  /** 線 cutter で切れる地物と、切ったあとの形 [{ feature, shape, pieces（新しい地物になる部分） }]。選んである地物に掛かっていればそれだけ、掛かっていなければ、線が横切るものすべて */
  #cuts(cutter) {
    const { geometry } = this.editor.layer, cut = geometry === 'line' ? splitLine : splitPolygon, larger = (p, q) => sizeOf[geometry](q) - sizeOf[geometry](p);
    /** 一番大きな部分を、もとの地物に残す。ほかは、同じ属性の新しい地物にする */
    const divide = (feature) => {
      const parts = feature.shape.map((part) => cut(part, cutter).toSorted(larger));
      return { feature, shape: parts.map(([largest]) => largest), pieces: parts.flatMap(([, ...rest]) => rest) };
    };
    const done = this.#nearby(cutter).map(divide).filter(({ pieces }) => pieces.length), chosen = new Set(this.chosen), picked = done.filter(({ feature }) => chosen.has(feature));
    return picked.length ? picked : done;
  }

  /** 線 cutter を描き終えたときに切れる地物（描いている間、赤く示すため） */
  cutBy(cutter) {
    if (cutter.length < 2 || this.#nearby(cutter).reduce((sum, { shape }) => sum + shape.flat(this.editor.layer.geometry === 'line' ? 1 : 2).length, 0) > PREVIEW_LIMIT) return [];
    return this.#cuts(cutter).map(({ feature }) => feature);
  }

  /** 地物を分割：描いた線で切る → 切れたか */
  split([cutter]) {
    const { geometry } = this.editor.layer, done = this.#cuts(cutter);
    if (!done.length) {
      notify('warning', '分割できません', `線が、${WORDS[geometry]}を${geometry === 'line' ? '' : '端から端まで'}横切るように描いてください。`);
      return false;
    }
    const add = done.flatMap(({ feature, pieces }) => pieces.map((piece) => ({ shape: [piece], values: [...feature.values] })));
    this.editor.apply('地物の分割', { shapes: done.map(({ feature, shape }) => [feature, shape]), add });
    notify('info', `${done.length} 件の地物を、${done.length + add.length} 件に分割しました`, '属性は、元の値のままです。');
    return true;
  }

  /** 選択地物を結合：1つの地物にまとめる。離れているものは、いくつかの部分を持つ1つの地物になる */
  async merge() {
    const { editor, chosen } = this, { layer } = editor, { geometry } = layer, parts = chosen.flatMap(({ shape }) => shape ?? []);
    const size = ({ shape }) => (geometry === 'point' || !shape ? 0 : shape.reduce((sum, part) => sum + sizeOf[geometry](part), 0));
    const largest = chosen.reduce((best, feature) => (size(feature) > size(best) ? feature : best));
    const answer = layer.fields.length ? await askMerge(layer, chosen, largest) : { base: largest, values: [] };
    if (!answer) return;
    const { base, values } = answer, joined = { point: () => parts, line: () => joinLines(parts), polygon: () => unitePolygons(parts) }[geometry]();
    editor.apply('地物の結合', { shapes: joined.length ? [[base, joined]] : [], values: [[base, values]], remove: chosen.filter((feature) => feature !== base) });
    notify('success', `${chosen.length} 件の地物を、1つに結合しました`, joined.length > 1 ? `離れた ${joined.length} つの部分からなる、マルチ${{ point: 'ポイント', line: 'ライン', polygon: 'ポリゴン' }[geometry]}です。` : '');
  }
}
