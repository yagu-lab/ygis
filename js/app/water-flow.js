/** 「水の流れ」レイヤの追加と、その流れの表の用意。レイヤが現れたときと、もとの DEM か解析範囲の面が変わったときに、裏側で作る（.ygis を開いたときも） */
import { explain } from '../core/problem.js';
import { hasHeights } from '../layers/dem-layer.js';
import { FlowLayer } from '../layers/flow-layer.js';

const NO_GROUND = 'もとの DEM がありません。';
const PAUSE_MS = 400;                  // 範囲の面を編集している間は、手が止まるのを、これだけ待ってから作り直す

export class WaterFlow {
  #busy = false;
  #timer = 0;

  constructor({ project, hydrology, begin }) {
    Object.assign(this, { project, hydrology, begin });
    for (const type of ['layers', 'style', 'ground']) project.on(type, () => this.#supply());
    project.on('data', () => {
      clearTimeout(this.#timer);
      this.#timer = setTimeout(() => this.#supply(), PAUSE_MS);
    });
  }

  /** パネルで選んでいる DEM と解析範囲の「水の流れ」レイヤを、一番上に加える。そのあとの表示・不透明度・並び順・削除は、ほかのレイヤと同じ */
  async add() {
    const { project, hydrology } = this, { rasters, name } = hydrology.source, { spec } = hydrology.range;
    await this.begin('水の流れを追加できませんでした', async (progress) => {
      const made = this.#originOf(rasters, spec), field = await hydrology.fieldOf(rasters, spec, progress);
      project.add(Object.assign(new FlowLayer({ name: `${name}_水の流れ`, grounds: rasters.map(({ uid }) => uid), within: spec }), { field, made }));
    });
  }

  /** 流れの表のないレイヤ・もとの変わったレイヤに、表をそろえる（見えているものだけ。1つずつ） */
  async #supply() {
    const { project, hydrology } = this;
    if (this.#busy) return;
    this.#busy = true;
    try {
      for (let layer; (layer = project.layers.find((each) => each.type === 'flow' && each.shown && !this.#isFresh(each)));) {
        const rasters = this.#rastersOf(layer), made = this.#originOf(rasters, layer.within);
        let field = null, trouble = NO_GROUND;
        if (rasters.length) try { [field, trouble] = [await hydrology.fieldOf(rasters, layer.within), '']; } catch (error) { trouble = explain(error); }
        Object.assign(layer, { field, trouble, made });
        project.emit('style', layer);
      }
    } finally {
      this.#busy = false;
    }
  }

  /** もとの DEM（1枚でもなければ、空） */
  #rastersOf({ grounds }) {
    const rasters = grounds.map((uid) => this.project.layers.find((layer) => layer.uid === uid && hasHeights(layer)));
    return rasters.every(Boolean) ? rasters : [];
  }

  /** 流れの表の、もとになるもの */
  #originOf(rasters, within) {
    const shape = this.hydrology.range.shapeOf(within);
    return { rasters, range: shape && `${shape.key}/${shape.whole}` };
  }

  /** レイヤの流れの表（か、流せない理由）が、いまの DEM と範囲から作ったものか */
  #isFresh(layer) {
    const { made } = layer, now = this.#originOf(this.#rastersOf(layer), layer.within);
    return !!made && made.range === now.range && made.rasters.length === now.rasters.length && made.rasters.every((raster, i) => raster === now.rasters[i]);
  }
}
