/**
 * 水文解析の「解析範囲」：面のレイヤの中だけで計算する（選ばなければ、DEM 全体）。
 *  範囲の決め方 spec = { uid（面のレイヤ）, picks（選んだ地物だけにするときの、その番号の一覧。全部なら null）, of（決めたときの、レイヤの地物の数）, whole（範囲の外から流れ込む水も数えるか） }。
 *  「水の流れ」レイヤと .ygis にも、この形で残す。面の形は写さないので、面を直すと、範囲もいっしょに変わる。
 */
import { growBox } from '../core/geometry.js';
import { extension } from '../io/open-files.js';

const MISSING = '解析範囲のレイヤの、元のファイルが見つかりません。';
const CHANGED = '解析範囲のレイヤの、地物の数が変わりました。範囲を選び直してください。';
const EMPTY = '解析範囲のレイヤに、ポリゴンがありません。';

const isPolygons = ({ type, geometry }) => type === 'vector' && geometry === 'polygon';
const isShapefile = ({ source }) => extension(source.entry ?? source.files[0].name) === 'shp';

export class FlowRange {
  #spec = null;                        // 選んだ spec（null なら DEM 全体）
  #stamps = new WeakMap();             // 地物の集まり → 番号（編集するたびに、新しい番号になる）
  #last = 0;
  #shape = null;                       // shapeOf の、前の答え

  /** selection：選ばれている地物、onChange()：範囲か、範囲にしている面の形が変わったとき */
  constructor({ project, selection, onChange }) {
    Object.assign(this, { project, selection, onChange });
    project.on('layers', () => { if (!project.layers.length) this.#spec = null; });      // 次に開くプロジェクトには、持ち越さない
    project.on('data', (data) => {
      this.#stamps.set(data, ++this.#last);
      if (this.layer?.data === data) onChange();
    });
  }

  #find(spec) { return spec && this.project.layers.find(({ uid }) => uid === spec.uid); }

  /** いまの範囲の決め方（DEM 全体なら null） */
  get spec() { return this.#find(this.#spec) ? this.#spec : null; }

  /** 範囲にしているレイヤ（DEM 全体なら null） */
  get layer() { return this.#find(this.spec) ?? null; }

  /** 選べるレイヤ（シェイプファイルのものを、先に並べる） */
  get layers() { return this.project.layers.filter(isPolygons).toSorted((a, b) => isShapefile(b) - isShapefile(a)); }

  /** 範囲のレイヤの中で、選ばれている地物の番号 */
  get #chosen() {
    const { layer, selection } = this;
    return layer && selection.layer?.data === layer.data ? layer.features.flatMap((feature, i) => (selection.features.has(feature) ? [i] : [])) : [];
  }

  /** 「選択した地物だけ」にできる（している）地物の数 */
  get pickCount() { return (this.spec?.picks ?? this.#chosen).length; }

  #set(spec) {
    this.#spec = spec;
    this.onChange();
  }

  /** 範囲にするレイヤを選ぶ（null なら DEM 全体）。範囲の外の水は、初めは数える */
  choose(layer) { this.#set(layer && { uid: layer.uid, picks: null, of: layer.features.length, whole: this.spec?.whole ?? true }); }

  /** いま選ばれている地物だけにする・全部に戻す */
  pick(isOn) { this.#set({ ...this.spec, picks: isOn ? this.#chosen : null, of: this.layer.features.length }); }

  /** 範囲の外から流れ込む水を、数えるか */
  countOutside(whole) { this.#set({ ...this.spec, whole }); }

  /** spec → 計算に使う形 { polygons（面の集まり）, box（それを囲む範囲）, whole, key（形が変わると変わる名前）, problem（使えない理由。使えるなら空） }（DEM 全体なら null） */
  shapeOf(spec) {
    const layer = this.#find(spec);
    if (!layer) return null;
    const { uid, picks, of, whole } = spec, { type, data, features } = layer, problem = type === 'missing' ? MISSING : picks && features.length !== of ? CHANGED : '';
    if (data && !this.#stamps.has(data)) this.#stamps.set(data, ++this.#last);
    const key = JSON.stringify([uid, picks, this.#stamps.get(data), problem]);
    if (this.#shape?.key !== key) {
      const polygons = problem ? [] : (picks?.map((i) => features[i]) ?? features).flatMap(({ shape }) => shape ?? []);
      this.#shape = { key, polygons, box: polygons.reduce((box, [outer]) => growBox(outer, box), undefined), problem: problem || (polygons.length ? '' : EMPTY) };
    }
    return { ...this.#shape, whole };
  }
}
