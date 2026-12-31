/**
 * 地点の集水域を求める道具：クリックした地点（近くの谷線に合わせた所）に水が集まる範囲を、地図に描いて、面積を出す。いくつでも続けて求められ、まとめてレイヤに保存できる。
 *  カーソルを動かすだけで、その地点の集水面積も分かる。道具を置く（小窓を閉じる）と、求めたものは消え、次は何もない所から始まる。
 *  「近くの谷線に合わせる」ときの吸着先：地図に谷線（「谷線」の小窓で見ているものか、谷線のレイヤ）が見えていれば、その線。なければ、計算で求まる谷線を、カーソルのまわりにだけ、細い破線（吸着ガイド）で見せる。ガイドは、この道具を使っている間だけの目安で、レイヤにはならない
 */
import { num } from '../core/format.js';
import { dashesNear, growBox, inBox } from '../core/geometry.js';
import { BASIN_STYLE, GUIDE_STYLE, OUTLET_STYLE, PROBE_STYLE } from '../map/mark-styles.js';
import { dischargeOf, hasDischarge, HOLED } from '../processing/hydrology.js';
import { degrees, meters } from '../ui/measure-rows.js';
import { notify } from '../ui/messages.js';

const SNAP_PX = 8;                       // 谷線から、画面でこれだけ離れていても、合わせる px
const GUIDE_PX = 120;                    // 吸着ガイドを見せる、カーソルからの広さ px
const DASH_PX = 6, GAP_PX = 5;           // 吸着ガイドの、破線の長さと隙間 px
const MOST_GUIDES = 20000;               // 吸着ガイドにする谷線の数の上限（多いときは、小さい沢から省く）
const FIELD = 'ha';
const MARKS = ['guide', 'basins', 'outlets', 'probe'];

const hectares = (area, digits) => `${num(area / 1e4, digits)} ha`;
/** 2つの地点が、同じ流出口か */
const isSame = ({ place: [e, n] }, { place: [x, y] }) => e === x && n === y;

export class BasinTool {
  cursor = 'crosshair';
  hint = 'クリック：その地点の集水域を求める　Esc：終わる　';
  #basins = [];                          // 求めた集水域（flow-worker.js の basins の答え）
  #turn = 0;                             // 道具を置くたびに増える番号（置く前のクリックの答えが、あとから届いても、描かないように）
  #probe = null;                         // カーソルの下の地点 { place, area }
  #next = null;                          // 次に調べる、カーソルの位置（なければ null）
  #isProbing = false;
  #guide = { state: '', links: [] };     // 吸着ガイドにする谷線 { state（何から求めたものか）, links: [{ line, box }] }

  /** context = { project, view, hydrology, labels（地図の文字）, tools, keepBasins(集水域の一覧) → レイヤに保存できたか } */
  constructor(context) {
    Object.assign(this, context);
    const { project, hydrology } = context;
    project.on('crs', () => { if (this.#isUsed) this.#clear(); });
    project.on('style', () => { if (this.#isUsed) this.tools.refresh(); });          // 谷線のレイヤを隠す・出すと、吸着先が変わる
    hydrology.on('change', () => {
      if (!this.#isUsed) return;
      if (!hydrology.source) this.#clear();
      this.#prepare();
    });
  }

  get #isUsed() { return this.tools.isUsing(this); }

  start() { this.#prepare(); }

  stop() {
    this.#turn++;
    this.#basins = [];
    this.#probe = this.#next = null;
    MARKS.forEach((name) => this.view.mark(name, null));
    this.labels.pin(null);
  }

  #clear() {
    this.#basins = [];
    this.#show();
  }

  /** 流向と集水面積を用意する。用意をやめたとき・できなかったときは、道具を置く */
  async #prepare() {
    const { hydrology, tools } = this, { state } = hydrology, isReady = await hydrology.getReady();
    if (!this.#isUsed || hydrology.state !== state) return;
    if (!isReady) { tools.use(null); return; }
    if (this.#isGuided) await this.#findGuide(); else this.view.mark('guide', null);
    tools.refresh();
  }

  /** 吸着ガイドを使うか（谷線に合わせる設定で、地図に谷線が見えていないとき） */
  get #isGuided() { return this.hydrology.settings.snaps && !this.hydrology.valleys.length; }

  /** 吸着ガイドにする谷線を求める（いまの設定で求めてあれば、すぐ） */
  async #findGuide() {
    const { hydrology } = this, { least } = hydrology.settings, state = `${hydrology.state}/${least}`;
    if (this.#guide.state === state) return;
    this.#guide = { state, links: [] };
    const { links: found } = await hydrology.ask('streams', { least: least * 1e4 }).catch(() => ({ links: [] })), links = found.toSorted((a, b) => b.area - a.area).slice(0, MOST_GUIDES);
    if (this.#guide.state === state) this.#guide.links = links.map(({ line }) => ({ line, box: growBox(line) }));
  }

  /** 吸着ガイドを、地点 place のまわりにだけ描く。破線の長さは、画面でいつも同じくらいになるよう、縮尺に合わせて倍々に変える */
  #drawGuide(place) {
    const { view } = this;
    if (!place || !this.#isGuided) { view.mark('guide', null); return; }
    this.#findGuide();
    const { point, pixel } = place, unit = 2 ** Math.round(Math.log2(pixel)), radius = GUIDE_PX * pixel;
    const dashes = this.#guide.links.filter(({ box }) => inBox(point, box, radius)).flatMap(({ line }) => dashesNear(point, line, radius, DASH_PX * unit, GAP_PX * unit));
    view.mark('guide', dashes.length ? { geometry: 'line', features: dashes.map((line) => ({ shape: [line] })), style: GUIDE_STYLE } : null);
  }

  // ---- 地図の操作 ----

  /** 画面の点 → { point（座標）, pixel（そこでの、画面の 1px の長さ m） }（標高のない所は null） */
  #placeAt(at) {
    const ground = at && this.view.pickGround(at.px, at.py);
    return ground && { point: [ground.e, ground.n], pixel: this.view.metersPerPixelAt(ground) };
  }

  /** 地点 → 流出口の決め方の一覧（1つだけ。flow-worker.js の spot・basins に渡すもの） */
  #spotsOf({ point, pixel }) { return this.hydrology.aim([point], pixel * SNAP_PX); }

  /** カーソルの下の地点の集水面積を見る。計算は1つずつ頼み、その間に動いた分は、最後の位置だけを見る */
  async move(at) {
    this.#next = at && { at };
    if (this.#isProbing || !this.hydrology.isReady) return;
    this.#isProbing = true;
    while (this.#next) {
      const place = this.#placeAt(this.#next.at), turn = this.#turn;
      this.#next = null;
      this.#drawGuide(place);
      const probe = place && await this.hydrology.ask('spot', { spots: this.#spotsOf(place) }).catch(() => null);
      if (turn !== this.#turn) continue;
      this.#probe = probe;
      this.view.mark('probe', this.#probe && { geometry: 'point', features: [{ shape: [this.#probe.place] }], style: PROBE_STYLE });
      this.tools.refresh();
    }
    this.#isProbing = false;
    if (!at) this.#leave();
  }

  /** カーソルが、地図の外に出た */
  #leave() {
    this.#probe = null;
    for (const name of ['guide', 'probe']) this.view.mark(name, null);
    this.tools.refresh();
  }

  async click(at) {
    const { hydrology } = this, place = this.#placeAt(at), turn = this.#turn;
    if (!place || !hydrology.isReady) return;
    const [basin] = await hydrology.ask('basins', { spots: this.#spotsOf(place) }).catch(() => [null]);
    if (turn !== this.#turn) return;
    if (!basin) { notify('info', hydrology.range.spec ? 'ここは、解析範囲の外です' : 'ここには、標高がありません'); return; }
    this.#basins = [...this.#basins.filter((other) => !isSame(other, basin)), basin];         // 同じ地点なら、置きかえる
    this.#show();
  }

  // ---- 見せる ----

  /** 求めた集水域を、面と流出口の点と「1.85 ha」の文字で描く */
  #show() {
    const { view, labels } = this, list = this.#basins;
    const areas = { type: 'vector', geometry: 'polygon', shown: true, opacity: 1, style: BASIN_STYLE, fields: [{ name: FIELD, type: 'N' }], features: list.map(({ rings, area }) => ({ shape: [rings], box: growBox(rings[0]), values: [area / 1e4] })) };
    view.mark('basins', list.length ? areas : null);
    view.mark('outlets', list.length ? { geometry: 'point', features: list.map(({ place }) => ({ shape: [place] })), style: OUTLET_STYLE } : null);
    labels.pin(list.length ? areas : null);
    this.tools.refresh();
  }

  card() {
    const { hydrology: { settings, isCut } } = this, list = this.#basins, basin = list.at(-1);
    const rows = [['カーソルの地点', this.#probe ? hectares(this.#probe.area, 3) : '—'], ['吸着先', !settings.snaps ? 'なし' : this.#isGuided ? 'ガイド（破線）' : '表示中の谷線']];
    if (basin) {
      const { area, highest, lowest, slope, longest } = basin;
      rows.push(['集水面積', `${hectares(area, 4)}（${num(area, 1)} ㎡）`], ['流出口の標高', meters(lowest)], ['最高標高', meters(highest)], ['比高差', meters(highest - lowest)], ['平均傾斜', degrees(slope)], ['最遠流路長', meters(longest)]);
      if (hasDischarge(settings)) rows.push(['最大流量の目安', `${num(dischargeOf(area, settings), 3)} m³/s`]);
    }
    const note = [list.length > 1 && `${list.length} か所のうち、最後の地点の値です。`, basin?.isCut && `⚠ ${isCut ? '解析範囲' : 'DEM'}の端に掛かっています。実際の集水域は、もっと広いことがあります。`, basin?.isHoled && `⚠ ${HOLED}`].filter(Boolean).join('\n');
    return { title: '地点の集水域', rows, note, buttons: list.length ? [
      { label: 'レイヤに保存…', primary: true, run: () => this.#keep() },
      { label: '1つ戻す', run: () => { this.#basins = list.slice(0, -1); this.#show(); } },
      { label: 'すべて消す', run: () => this.#clear() },
    ] : [] };
  }

  async #keep() {
    const kept = this.#basins;
    if (!await this.keepBasins(kept) || !this.#isUsed) return;
    this.#basins = this.#basins.filter((basin) => !kept.includes(basin));
    if (this.#basins.length) this.#show(); else this.tools.use(null);        // 保存したら、できたレイヤを見せる（保存している間に求めた地点があれば、続ける）
  }
}
