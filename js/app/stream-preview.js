/**
 * 「谷線」：いまの設定で求まる谷線（流路網）を、地図に一時的に描き、次数ごとの本数・延長・勾配を小窓に出す。そのまま、レイヤに保存できる。
 *  道具ではないので、「地点の集水域」などの道具を使っている間も、出したままにできる（見えている谷線には、地点が吸い付く）。
 *  設定（DEM・解析範囲・細かさ・集水面積）を変えると、その場で求め直す。閉じると、地図からも消える。
 *  知らせる出来事：'change'（開け閉めしたか、小窓の内容が変わった）
 */
import { Emitter } from '../core/emitter.js';
import { num, short } from '../core/format.js';
import { explain } from '../core/problem.js';
import { gradesOf, sketchOf } from '../processing/hydrology.js';
import { degrees } from '../ui/measure-rows.js';
import { notify } from '../ui/messages.js';

const MARK = 'streams';
const MOST_LINES = 1e5;                  // 描いて、保存できる谷線の数の上限

const rowOf = (name, { count, length, slope }) => [name, `${num(count)} 本`, `${num(length)} m`, degrees(slope)];

export class StreamPreview extends Emitter {
  #wanted = null;                        // 何から求めるものか（DEM と設定から作る名前。閉じているときは null）
  #found = null;                         // 見せているもの { links, bridged, within（flow-worker.js の streams の答え）, least（集水面積 ha）, name（DEM の名前）, grades, total（gradesOf のまとめ） }

  /** context = { project, view, hydrology, keep(見せているもの) → レイヤに保存できたか } */
  constructor(context) {
    super();
    Object.assign(this, context);
    const { project, hydrology } = context;
    project.on('crs', () => this.close());
    hydrology.on('change', () => { if (this.isOpen) this.#renew(); });
  }

  get isOpen() { return this.#wanted !== null; }

  toggle() { if (this.isOpen) this.close(); else this.#renew(); }

  close() {
    if (!this.isOpen) return;
    this.#wanted = null;
    this.#show(null);
  }

  /** いまの設定で求め直す（変わっていなければ、何もしない）。求まるまでは、前のものを見せておく */
  async #renew() {
    const { hydrology } = this, { source, state, settings: { least } } = hydrology, wanted = `${state}/${least}`;
    if (!source) { this.close(); return; }
    if (wanted === this.#wanted) return;
    this.#wanted = wanted;
    this.emit('change');
    const isCurrent = () => this.#wanted === wanted, isReady = await hydrology.getReady();
    if (!isCurrent()) return;                                                // 待っている間に、閉じたか、設定が変わった
    const answer = isReady && await hydrology.ask('streams', { least: least * 1e4 }).catch((error) => {
      if (isCurrent() && error.name !== 'AbortError') notify('error', '谷線を求められませんでした', explain(error));
    });
    if (!isCurrent()) return;
    if (answer) this.#show({ ...answer, ...gradesOf(answer.links), least, name: source.name }); else this.close();
  }

  #show(found) {
    const { project: { epsg }, view, hydrology } = this, isDrawn = !!found?.links.length && found.links.length <= MOST_LINES, sketch = isDrawn ? sketchOf(found.links, epsg) : null;
    this.#found = found;
    view.mark(MARK, sketch && { geometry: 'line', features: sketch.features, categories: sketch.categories, style: sketch.style });
    hydrology.setSketch(sketch);
    this.emit('change');
  }

  /** 小窓に出す内容（js/ui/map-cards.js。閉じているか、まだ求まっていなければ null） */
  card() {
    const found = this.#found;
    if (!found) return null;
    const { links: { length: count }, grades, total, least, within } = found, condition = ['集水面積', `${short(least)} ha 以上`];
    if (!count) return { title: '谷線', rows: [condition], note: 'この広さの水が集まる谷は、ありません。集水面積を小さくしてください。', buttons: [] };
    if (count > MOST_LINES) return { title: '谷線', rows: [condition], note: `谷線が多すぎて、表示できません（${num(total.count)} 本）。集水面積を大きくしてください。`, buttons: [] };
    return {
      title: '谷線', grid: [['次数', '本数', '延長', '平均勾配'], ...grades.map((grade) => rowOf(`${grade.order}次谷`, grade)), rowOf('合計', total)],
      rows: [condition, ['谷密度', `${num(total.length / (within / 1e4), 1)} m/ha`]], buttons: [{ label: 'レイヤに保存…', primary: true, run: () => this.#keep() }],
    };
  }

  async #keep() {
    const kept = this.#found;
    if (await this.keep(kept) && this.#found === kept) this.close();         // 保存したら、できたレイヤを見せる
  }
}
