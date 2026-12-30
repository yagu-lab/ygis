/**
 * 印刷レイアウトの中身：用紙の設定と、その上に並ぶパーツ（マップフレーム・凡例・テキストなど）。はじめは、何も載っていない白紙。画面には関わらない。
 *  レイアウトは、いくつか作れる（book.js）。1つ分の中身を「ページ」と呼び、Sheet は、そのうちの開いている1つを、見せたり直したりする。
 *  長さはすべて mm（用紙の左上から）、文字の大きさは pt。parts は、後ろのものほど手前に重なる。パーツは番号（id）で見分け、.ygis にも残す。
 *  マップフレームは、いくつでも置ける。凡例と縮尺記号は、target のマップフレームに合わせる。
 *  知らせる出来事：'change'（中身が変わった）、'select'（選んでいるパーツが変わった）、'edited'（保存が必要な変更があった）
 */
import { Emitter } from '../core/emitter.js';
import { clamp, within } from '../core/format.js';
import { isHexColor } from '../map/color-ramps.js';

const PAPERS = { A4: { short: 210, long: 297, zoom: 1 }, A3: { short: 297, long: 420, zoom: Math.SQRT2 } };      // zoom：新しいパーツと文字を、A4 の何倍の大きさにするか
const BLANK = { paper: 'A4', landscape: false, margin: 10, border: false, parts: [] };
export const MARGINS = [5, 25];
export const FONT_SIZES = [4, 72];
export const THICKNESSES = [0.05, 3];  // 枠線の太さ mm
export const PADS = [0, 20];           // 枠と中身の間 mm
export const HALOS = [0.1, 2];         // ハロー（文字の縁取り）の幅 mm
export const COUNTS = [1, 10];         // 縮尺記号の目盛りの数
const LIMIT = 100;                     // 元に戻せる回数
const MERGE_MS = 1500;                 // 同じ設定を続けて変えたとき、1回の変更にまとめる時間
const INSET = 4;                       // 新しいパーツを、余白の線からどれだけ内側に置くか
const SHIFT = 5;                       // 同じ種類のパーツを続けて置くとき、重ならないようにずらす長さ

/** 枠線（frame：付けるか、line：色、thickness：太さ mm）と、背景（ground：塗るか、fill：色、fillOpacity：不透明度）。どのパーツでも同じ形 */
const box = (frame, ground) => ({ frame, line: '#000000', thickness: 0.25, ground, fill: '#ffffff', fillOpacity: 1 });
/** ハロー（文字や記号の縁取り）。halo：付けるか、haloColor：色、haloWidth：外側へ、はみ出す長さ mm */
const HALO = { halo: false, haloColor: '#ffffff', haloWidth: 0.5 };

/** パーツの種類（ツールバーに並べる順）。icon：印の名前、size：初めの大きさ（A4 のとき。A3 では、文字と一緒に大きくなる）、steady：A3 でも同じ大きさで置くか、first：初めの設定 */
export const PARTS = {
  map: { label: 'マップフレーム', icon: 'mapFrame', size: [90, 65], first: { center: null, scale: 0, frame: true, line: '#000000', thickness: 0.25 } },      // center：[東, 北]（null なら、まだ決めていない）、scale：縮尺の分母
  north: { label: '方位記号', icon: 'north', size: [12.3, 15], steady: true, first: { design: 'arrow', ...HALO, ...box(false, false) } },
  scalebar: { label: '縮尺記号', icon: 'scaleBar', size: [62, 12], first: { target: 0, look: 'band', unit: 'm', count: 4, ratio: true, size: 9, ...HALO, ...box(false, true) } },
  legend: { label: '凡例', icon: 'legend', size: [62, 20], first: { target: 0, title: '凡例', size: 9, columns: 1, order: [], rows: {}, pad: 2, ...HALO, ...box(true, true) } },      // order：凡例の中での並び（レイヤの uid。空なら、レイヤパネルの順）、rows：レイヤの uid → 変えた設定（legend.js の rowOf）
  text: { label: 'テキスト', icon: 'textBox', size: [90, 12], first: { text: '', size: 14, bold: false, align: 'center', color: '#000000', pad: 1.5, ...HALO, ...box(false, true) } },
  polygon: { label: 'ポリゴン', icon: 'rectangle', size: [80, 50], first: { ...box(true, true), fill: '#eef1ef' } },
  credit: { label: '出典情報', icon: 'credit', size: [80, 15], first: { own: false, text: '', sources: true, crs: true, date: true, note: '', size: 7, align: 'left', pad: 1.5, ...HALO, ...box(false, true) } },      // own：文を自分で書くか（text）。書かないなら、sources・crs・date・note から自動で作る
};
/** 地図や背景になるもの。新しく加えるとき、文字や記号より奥に入れ、用紙を替えたときは、用紙と一緒に伸び縮みする */
const BASES = ['map', 'polygon'];

const ALIGNS = ['left', 'center', 'right'], isFlag = (value) => typeof value === 'boolean', isText = (value) => typeof value === 'string', isPlace = within(-1000, 1000), isLength = within(0.5, 1000);
const isRow = (row) => typeof row === 'object' && !!row && ['shown', 'named', 'only'].every((key) => ['undefined', 'boolean'].includes(typeof row[key])) && ['undefined', 'string'].includes(typeof row.name);
/** ファイルに記録されていた設定が、使えるものかを調べる関数 */
const CHECKS = {
  x: isPlace, y: isPlace, w: isLength, h: isLength,
  center: (value) => Array.isArray(value) && value.length === 2 && value.every(Number.isFinite), scale: within(1, 1e9), target: Number.isInteger,
  text: isText, title: isText, note: isText, size: within(...FONT_SIZES), bold: isFlag, align: (value) => ALIGNS.includes(value), color: isHexColor,
  frame: isFlag, line: isHexColor, thickness: within(...THICKNESSES), ground: isFlag, fill: isHexColor, fillOpacity: within(0, 1), pad: within(...PADS), halo: isFlag, haloColor: isHexColor, haloWidth: within(...HALOS),
  columns: (value) => [1, 2, 3].includes(value), order: (value) => Array.isArray(value) && value.every(isText), rows: (value) => !!value && typeof value === 'object' && Object.values(value).every(isRow),
  design: isText, look: isText, unit: (value) => ['m', 'km'].includes(value), count: (value) => Number.isInteger(value) && within(...COUNTS)(value), ratio: isFlag, own: isFlag, sources: isFlag, crs: isFlag, date: isFlag,
};

const LENGTHS = ['x', 'y', 'w', 'h', 'size'];
const half = (value) => Math.round(value * 2) / 2;
const tidy = (place) => Object.fromEntries(Object.entries(place).map(([key, value]) => [key, +value.toFixed(1)]));
/** Ver.0.40 の「タイトル」は、文字を真ん中にそろえた「テキスト」にする */
const fromOld = (part) => (part?.type === 'title' ? { ...part, type: 'text', y: part.y + Math.max(0, part.h - part.size * 0.5) / 2, h: 1 } : part);

/** マップフレームに映っている範囲 [西, 南, 東, 北]（場所が決まっていなければ null） */
export function extentOf({ center, scale, w, h }) {
  if (!center) return null;
  const wide = w * scale / 2000, tall = h * scale / 2000;
  return [center[0] - wide, center[1] - tall, center[0] + wide, center[1] + tall];
}

// ---- ページ（レイアウト1つ分の中身と、元に戻すための記録） ----

/**
 * 中身 state（{ paper, landscape, margin, border, parts }）から、ページを作る。番号のない（前の版の）パーツと、番号の重なったパーツには、新しい番号を付ける
 * past・future：元に戻す・やり直すための中身（文字にしたもの）、lastMap：最後に選んだマップフレームの番号、lastId：最後に付けたパーツの番号
 */
function pageOf(state) {
  const page = { state, past: [], future: [], lastMap: 0, lastId: Math.max(0, ...state.parts.map(({ id }) => id)) }, used = new Set();
  for (const part of state.parts) {
    if (!part.id || used.has(part.id)) part.id = ++page.lastId;
    used.add(part.id);
  }
  return page;
}
/** 白紙（A4 縦） */
export const blankPage = () => pageOf(structuredClone(BLANK));
/** 同じ中身の、新しいページ */
export const copyOf = ({ state }) => pageOf(structuredClone(state));
/** 一度でも使ったか */
export const isUsed = ({ state, past }) => state.parts.length > 0 || past.length > 0;

/** 記録（ページの state を、ファイルに書いたもの）から戻す。使えない記録なら、白紙にする */
export function savedPage(saved) {
  if (!saved || !(saved.paper in PAPERS) || !Array.isArray(saved.parts)) return blankPage();
  const parts = saved.parts.map(fromOld).filter((part) => Object.hasOwn(PARTS, part?.type) && ['x', 'y', 'w', 'h'].every((key) => CHECKS[key](part[key]))).map((part) => {
    const { id, type, x, y, w, h } = part, first = structuredClone(PARTS[type].first);
    for (const key of Object.keys(first)) if (key in part && CHECKS[key](part[key])) first[key] = part[key];
    return { id: Number.isInteger(id) && id > 0 ? id : 0, type, x, y, w, h, ...first };
  });
  return pageOf({ paper: saved.paper, landscape: !!saved.landscape, margin: within(...MARGINS)(saved.margin) ? saved.margin : BLANK.margin, border: saved.border === true, parts });
}

/** 地図の座標系が変わって、マップフレームの場所が使えなくなったとき */
export function forgetPlaces(page) {
  page.state.parts.forEach((part) => { if (part.type === 'map') part.center = null; });
  Object.assign(page, { past: [], future: [] });
}

export class Sheet extends Emitter {
  #page = blankPage();
  #selected = 0;                       // 選んでいるパーツの番号（0 なら、なし）
  #last = {};                          // 最後の変更 { key, time }

  /** 別のページに替える */
  open(page) {
    this.#page = page;
    this.#last = {};
    this.#selected = 0;
    this.emit('select');
    this.emit('change');
  }

  get #state() { return this.#page.state; }
  get paper() { return this.#state.paper; }
  get landscape() { return this.#state.landscape; }
  get margin() { return this.#state.margin; }
  /** 図枠（余白の線）を印刷するか */
  get border() { return this.#state.border; }
  get parts() { return this.#state.parts; }
  /** 用紙の [幅, 高さ] mm */
  get size() { const { short, long } = PAPERS[this.paper]; return this.landscape ? [long, short] : [short, long]; }
  get zoom() { return PAPERS[this.paper].zoom; }
  /** 用紙の名前（「A4 横」など） */
  get name() { return `${this.paper} ${this.landscape ? '横' : '縦'}`; }
  get maps() { return this.parts.filter(({ type }) => type === 'map'); }
  /** 操作の相手のマップフレーム：選んでいるもの。ほかのパーツを選んでいる間は、最後に選んだもの（なければ null） */
  get map() { return this.maps.find(({ id }) => id === this.#page.lastMap) ?? this.maps[0] ?? null; }
  /** 図面の題（一番大きな文字のテキストを、1行にしたもの。なければ空） */
  get title() { return (this.parts.filter(({ type, text }) => type === 'text' && text.trim()).toSorted((a, b) => b.size - a.size)[0]?.text ?? '').replace(/\s+/g, ' ').trim(); }
  get selected() { return this.find(this.#selected); }
  get canUndo() { return this.#page.past.length > 0; }
  get canRedo() { return this.#page.future.length > 0; }

  find(id) { return this.parts.find((part) => part.id === id) ?? null; }
  /** 凡例・縮尺記号が合わせるマップフレーム（なければ null） */
  targetOf({ target }) { const { maps } = this; return maps.find(({ id }) => id === target) ?? maps[0] ?? null; }
  /** パーツの名前。同じ種類が2つ以上あるときは、番号を付ける */
  nameOf({ id, type }) {
    const twins = this.parts.filter((part) => part.type === type).map((part) => part.id).sort((a, b) => a - b);
    return `${PARTS[type].label}${twins.length > 1 ? ` ${twins.indexOf(id) + 1}` : ''}`;
  }

  /** すべてのパーツを囲む範囲 { x, y, w, h }。枠線の太さと、まわりに空ける幅 pad を含み、用紙からは、はみ出さない（パーツがなければ、用紙の全体） */
  bounds(pad) {
    const [width, height] = this.size, around = ({ frame, thickness }) => pad + (frame ? thickness / 2 : 0);
    if (!this.parts.length) return { x: 0, y: 0, w: width, h: height };
    const edge = (pick, choose) => choose(...this.parts.map(pick)), x = Math.max(0, edge((part) => part.x - around(part), Math.min)), y = Math.max(0, edge((part) => part.y - around(part), Math.min));
    return { x, y, w: Math.min(width, edge((part) => part.x + part.w + around(part), Math.max)) - x, h: Math.min(height, edge((part) => part.y + part.h + around(part), Math.max)) - y };
  }

  // ---- 変える・元に戻す ----

  /** まだ場所の決まっていないマップフレーム part に、場所と縮尺を入れる（元に戻す対象にも、保存が必要な変更にも数えない） */
  aim(part, { center, scale }) {
    Object.assign(part, { center, scale });
    this.emit('change');
  }

  /** 変更 run() を行う。key：同じ key の続いた変更は、元に戻すときに1回とみなす（文字：短い間に続いたもの、オブジェクト：1回のドラッグ） */
  #edit(run, key = null) {
    const now = performance.now(), { key: before, time } = this.#last, same = key !== null && key === before && (typeof key === 'object' || now - time < MERGE_MS);
    if (!same) {
      const { past } = this.#page;
      Object.assign(this.#page, { past: [...past, JSON.stringify(this.#state)].slice(-LIMIT), future: [] });
    }
    this.#last = { key, time: now };
    run();
    this.emit('change');
    this.emit('edited');
  }

  /** パーツの設定を変える。もう用紙にないパーツ（動かしている間に消したなど）なら、何もしない */
  change(part, changes, key = null) {
    if (!this.parts.includes(part)) return;
    this.#edit(() => Object.assign(part, Object.fromEntries(Object.entries(changes).map(([name, value]) => [name, LENGTHS.includes(name) ? +value.toFixed(2) : value]))), typeof key === 'string' ? `${part.id}/${key}` : key);
  }

  /** 用紙の余白と図枠を変える（パーツは動かさない） */
  setMargin({ margin = this.margin, border = this.border }, key = null) { this.#edit(() => Object.assign(this.#state, { margin: clamp(margin, ...MARGINS), border }), key); }

  /**
   * 用紙の大きさと向きを変えて、パーツを新しい用紙に合わせる。
   * マップフレームとポリゴンは、余白の内側と一緒に伸び縮みする。ほかのパーツは、近い方の端からの距離を保つ。A4 と A3 では、文字の大きさも変わる
   */
  setPaper(paper, landscape) {
    if (paper === this.paper && landscape === this.landscape) return;
    this.#edit(() => {
      const before = this.size, zoom = this.zoom, { margin } = this;
      Object.assign(this.#state, { paper, landscape });
      const after = this.size, grow = this.zoom / zoom;
      for (const part of this.parts) {
        const isBase = BASES.includes(part.type);
        if ('size' in part) part.size = clamp(half(part.size * grow), ...FONT_SIZES);
        for (const [k, at, long] of [[0, 'x', 'w'], [1, 'y', 'h']]) {
          const inside = before[k] - margin * 2, room = after[k] - margin * 2, start = part[at] - margin, length = isBase ? part[long] * room / inside : Math.min(part[long] * grow, room);
          const place = (start + part[long] / 2) / inside, rest = inside - start - part[long];
          const next = isBase ? start * room / inside : place < 1 / 3 ? start * grow : place > 2 / 3 ? room - rest * grow - length : place * room - length / 2;
          Object.assign(part, tidy({ [at]: margin + (isBase ? next : clamp(next, -margin, Math.max(-margin, room + margin - length))), [long]: length }));
        }
      }
    });
  }

  /** 新しいパーツを置く所。1つ目のマップフレームは、余白の内側いっぱい。ほかは、地図の端の、じゃまになりにくい所 */
  #placeOf(type) {
    const { size: [width, height], margin, zoom } = this, { size, steady } = PARTS[type], [w, h] = size.map((length) => length * (steady ? 1 : zoom)), inset = margin + INSET * zoom, right = width - inset - w, bottom = height - inset - h, twins = this.parts.filter((part) => part.type === type).length;
    if (type === 'map' && !twins) return { x: margin, y: margin, w: width - margin * 2, h: height - margin * 2 };
    const middle = [(width - w) / 2, (height - h) / 2], [x, y] = { map: [inset, bottom], north: [right, inset], scalebar: [inset, bottom], legend: [right, inset + 19 * zoom], text: [middle[0], inset], polygon: middle, credit: [right, bottom] }[type];
    const step = (type === 'text' ? twins * (h / zoom + 2) : twins % 6 * SHIFT) * zoom;
    return { x: type === 'text' ? x : clamp(x + (x > width / 2 ? -step : step), 0, width - w), y: clamp(y + (y > height / 2 ? -step : step), 0, height - h), w, h };
  }

  /** パーツを加えて、選ぶ → 加えたパーツ */
  add(type) {
    const { map, parts, zoom } = this, first = structuredClone(PARTS[type].first);
    if (first.size) first.size = half(first.size * zoom);
    if ('target' in first) first.target = map?.id ?? 0;
    let part = null;
    this.#edit(() => {
      part = { id: ++this.#page.lastId, type, ...tidy(this.#placeOf(type)), ...first };
      parts.splice(BASES.includes(type) ? parts.findLastIndex((other) => BASES.includes(other.type)) + 1 : parts.length, 0, part);
    });
    this.select(part);
    return part;
  }

  remove(part) {
    this.#edit(() => this.parts.splice(this.parts.indexOf(part), 1));
    this.select(null);
  }

  /** 重なりの順を入れ替える。ids：手前のものから順に並べた番号 */
  arrange(ids) { this.#edit(() => this.parts.sort((a, b) => ids.indexOf(b.id) - ids.indexOf(a.id))); }

  /** 重なりを step だけ手前（負なら奥）へ動かす（Infinity なら、一番手前） */
  raise(part, step) {
    const { parts } = this, from = parts.indexOf(part), to = clamp(from + step, 0, parts.length - 1);
    if (from >= 0 && to !== from) this.#edit(() => parts.splice(to, 0, ...parts.splice(from, 1)));
  }
  canRaise(part, step) { const to = this.parts.indexOf(part) + Math.sign(step); return !!part && to >= 0 && to < this.parts.length; }

  select(part) {
    if (part?.type === 'map') this.#page.lastMap = part.id;
    if ((part?.id ?? 0) === this.#selected) return;
    this.#selected = part?.id ?? 0;
    this.emit('select');
  }

  undo() { const { past, future } = this.#page; this.#travel(past, future); }
  redo() { const { past, future } = this.#page; this.#travel(future, past); }

  #travel(from, to) {
    if (!from.length) return;
    to.push(JSON.stringify(this.#state));
    this.#page.state = JSON.parse(from.pop());
    this.#last = {};
    this.emit('select');
    this.emit('change');
    this.emit('edited');
  }
}
