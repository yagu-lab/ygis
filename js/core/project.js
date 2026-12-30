/**
 * プロジェクト：レイヤとグループの木・選択中のレイヤ・座標系を管理する。
 *  root.children は上に表示するものほど前（レイヤパネルの並びと同じ）。layers は、木をたどってレイヤだけを同じ順に並べたもの。
 *  地面（ground）：種類が DEM のラスタすべて。3D の形と、計測・断面図に使う。レイヤの表示・非表示とは関係なく働き、重なる所では上のレイヤを使う。
 *  森　（trees） ：種類が DCM のラスタのうち、プロパティの「森の立体化」（style.stands）を ON にしたもの。3D で、地面の上に立てる。ON にできるのは 3D の間だけで、2D に戻すと切れる（layTreesDown）。
 *  足場（footing）：3D で、点・線・面や視点を置く高さ。ふだんは地面と同じで、DEM が1枚もないときだけ、代わりに DSM の表面を使う（計測には使わない）。
 *  知らせる出来事：
 *   'layers'（増減・並び順・名前）、'style'（見た目・表示の切替。対象のレイヤかグループ付き）、'data'（地物の編集。対象の FeatureSet 付き）、
 *   'selection'（選択中のレイヤ・グループ）、'crs'、'ground'（地面か森が変わった）、'dirty'（保存が必要な変更があった）
 */
import { Emitter } from './emitter.js';
import { getCrs } from './crs.js';
import { Surface } from './surface.js';
import { Group } from '../layers/layer-node.js';

const sameList = (a, b) => a.length === b.length && a.every((item, i) => item === b[i]);
/** 複製したレイヤ（同じ高さの表）は、1枚に数える */
const single = (layer, i, list) => list.findIndex(({ raster }) => raster === layer.raster) === i;

export class Project extends Emitter {
  root = new Group('');
  layers = [];
  selected = null;                // 選択中のレイヤかグループ（いくつも選んでいるときは、最後に選んだもの）
  picked = [];                    // 選択中のものすべて（selected を含む）
  epsg = null;
  ground = [];                    // 種類が DEM のラスタ（上のレイヤほど前）
  trees = [];                     // 3D で立てる森のレイヤ（上のレイヤほど前。非表示のものも含む）
  woods = [];                     // 木の高さが分かるレイヤ（DCM・DSM。立てているものほど前）
  terrain = new Surface([]);      // 地面（surface.js）
  footing = this.terrain;         // 足場（surface.js）

  get crs() { return getCrs(this.epsg); }
  get hasRaster() { return this.layers.some((l) => l.isRaster); }
  get hasDem() { return this.ground.length > 0; }
  /** 表示しているレイヤの出典（同じものは1つにまとめる） */
  get credits() { return [...new Set(this.layers.filter((l) => l.shown && l.credit).flatMap((l) => l.credit.split('／')))]; }
  /** 3D で見るもの（DEM・DSM・DCM）があるか */
  get hasRelief() { return this.hasDem || this.woods.length > 0; }

  /** 地図の座標系を変える。ベクタは変換し直す（ラスタは変換できないので、ラスタがあるときは変えられない） */
  setCrs(epsg) {
    if (this.epsg === epsg) return;
    this.epsg = epsg;
    if (epsg) new Set(this.layers.filter((l) => l.type === 'vector').map((l) => l.data)).forEach((data) => data.projectTo(epsg));
    this.emit('crs');
  }

  /** レイヤかグループを、parent の index 番目（省略時は一番上）に加えて選択する */
  add(node, { parent = this.root, index = 0 } = {}) {
    if (this.epsg === null && node.epsg) this.setCrs(node.epsg);
    if (node.type === 'vector' && !this.#shares(node.data)) node.data.projectTo(this.epsg);
    parent.put([node], index);
    this.#changed();
    this.select(node);
  }

  #shares(data) { return this.layers.some((l) => l.data === data); }

  /** 選択中のものを、並びの順にした一覧。グループごと選んでいるときは、その中のものを除く（まとめて動かす・消す・グループにするとき） */
  get chosen() {
    const from = (nodes) => nodes.flatMap((node) => (this.picked.includes(node) ? [node] : from(node.children ?? [])));
    return from(this.root.children);
  }

  /** nodes（chosen の形の一覧）を取り除く（グループは、中のレイヤごと） */
  remove(nodes) {
    const [{ parent }] = nodes, index = parent.children.indexOf(nodes[0]);
    nodes.forEach((node) => node.parent.take(node));
    this.#changed();
    if (this.selected && !this.root.holds(this.selected)) this.select(parent.children[Math.min(index, parent.children.length - 1)] ?? (parent === this.root ? null : parent));
    else this.select(this.selected, this.picked.filter((node) => this.root.holds(node)));
    if (!this.root.children.length) this.setCrs(null);
  }

  /** before を after に入れ替える（リンク切れの修復） */
  replace(before, after) {
    if (after.type === 'vector' && !this.#shares(after.data)) after.data.projectTo(this.epsg);
    const { parent } = before;
    parent.put([after], parent.take(before));
    this.#changed();
    const swap = (node) => (node === before ? after : node);
    this.select(swap(this.selected), this.picked.map(swap));
  }

  /** 中身をすべて入れ替える（プロジェクトを開く・新しく始める） */
  reset(epsg = null, nodes = []) {
    this.root = new Group('');
    this.#changed();
    this.select(null);
    this.setCrs(epsg);
    this.root.put(nodes, 0);
    this.#changed();
    this.select(this.layers[0] ?? nodes[0] ?? null);
  }

  /** nodes（chosen の形の一覧）を、並びの順のまま、parent の index 番目へ動かす */
  move(nodes, parent, index) {
    if (nodes.some((node) => node.type === 'group' && node.holds(parent))) return;
    const next = parent.children.slice(index).find((node) => !nodes.includes(node));      // 動かさないもののうち、すぐ下に来るもの
    nodes.forEach((node) => node.parent.take(node));
    parent.put(nodes, next ? parent.children.indexOf(next) : parent.children.length);
    this.#changed();
  }

  /** nodes（chosen の形の一覧）を、1つの新しいグループに入れる。グループは、一番上のもののあった所にできる */
  wrap(nodes, name) {
    const [{ parent }] = nodes, index = parent.children.indexOf(nodes[0]);
    nodes.forEach((node) => node.parent.take(node));
    const group = new Group(name, nodes);
    parent.put([group], index);
    this.#changed();
    this.select(group);
  }

  /** グループを解いて、中のレイヤを外に出す */
  unwrap(group) {
    const { parent, children } = group, index = parent.take(group);
    parent.put(children, index);
    this.#changed();
    this.select(children[0] ?? null);
  }

  /** node を選ぶ。picked：いっしょに選んでおくもの（node を含む。省くと、node だけになる） */
  select(node, picked = node ? [node] : []) {
    if (this.selected === node && sameList(this.picked, picked)) return;
    Object.assign(this, { selected: node, picked });
    this.emit('selection');
  }

  rename(node, name) {
    node.name = name;
    this.#changed();
  }

  /** target（1つか、一覧）の visible・opacity などを変える。グループの表示の切替は、中のレイヤの見た目も変える */
  setDisplay(target, changes) {
    const nodes = [target].flat();
    nodes.forEach((node) => Object.assign(node, changes));
    new Set(nodes.flatMap((node) => [...(node.layers ?? []), node])).forEach((node) => this.emit('style', node));
    this.emit('dirty');
  }

  setStyle(layer, changes) {
    Object.assign(layer.style, changes);
    this.#updateGround();          // 「森の立体化」の入・切
    this.emit('style', layer);
    this.emit('dirty');
  }

  /** 「森の立体化」を、すべて OFF にする（2D に戻したとき） */
  layTreesDown() { this.trees.forEach((layer) => this.setStyle(layer, { stands: false })); }

  /** ラスタの種類（js/layers/dem-layer.js の RASTER_KINDS）を変える。見た目も、その種類に合ったものになる */
  setKind(layer, kind) {
    layer.setKind(kind);
    this.#changed();
    this.emit('style', layer);
  }

  /** 地物を編集したことを知らせる */
  touch(data) { this.emit('data', data); }

  /** レイヤの並びが変わったときの整え */
  #changed() {
    this.layers = this.root.layers;
    this.#updateGround();
    this.emit('layers');
    this.emit('dirty');
  }

  /** 地面と森を、いまのレイヤから集め直す */
  #updateGround() {
    const rasters = this.layers.filter((l) => l.type === 'dem'), ground = rasters.filter((l) => l.kind === 'dem').filter(single);
    const trees = rasters.filter((l) => l.kind === 'dcm' && l.style.stands), woods = [...trees, ...rasters.filter((l) => ['dcm', 'dsm'].includes(l.kind) && !trees.includes(l))];
    const same = sameList(ground, this.ground);
    if (same && sameList(trees, this.trees) && sameList(woods, this.woods)) return;
    Object.assign(this, { ground, trees, woods });
    if (!same) this.terrain = new Surface(ground);
    const steps = ground.length ? ground : rasters.filter((l) => l.kind === 'dsm').filter(single);
    if (ground.length) this.footing = this.terrain;
    else if (!sameList(steps, this.footing.rasters)) this.footing = new Surface(steps);
    this.emit('ground');
  }

  /** 範囲のあるレイヤ（ラスタ・ベクタ）のうち表示中のもの（なければ全部）を合わせた範囲 [西, 南, 東, 北]。なければ null */
  extent(layers = this.layers) {
    const all = layers.filter((l) => l.extent), shown = all.filter((l) => l.shown);
    const list = (shown.length ? shown : all).map((l) => l.extent);
    if (!list.length) return null;
    return [0, 1, 2, 3].map((i) => Math[i < 2 ? 'min' : 'max'](...list.map((b) => b[i])));
  }

  /** その地点の地面の高さ（なめらかに補間した値。なければ null） */
  heightAt(e, n) { return this.terrain.heightAt(e, n); }

  /** その地点の木の高さ m（表示中の DCM・DSM から、なめらかに補間した値。立てている森を先に見る。なければ null） */
  treeAt(e, n) {
    for (const layer of this.woods) {
      const z = layer.shown ? new Surface([layer]).heightAt(e, n) : null;
      if (z === null) continue;
      if (layer.kind === 'dcm') return z;
      const base = this.heightAt(e, n);
      return base === null ? null : z - base;
    }
    return null;
  }
}
