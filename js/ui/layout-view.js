/**
 * 「レイアウト」のタブの画面：用紙を真ん中に出し、パーツを動かす・大きさを変える・文字を直す。
 *  パーツの設定は「プロパティ」パネルの「パーツ」（layout-form.js）、重なりの順は「パーツ一覧」パネル（parts-panel.js）、用紙の中身は js/sheet/sheet.js、パーツの絵は js/sheet/draw.js。
 *  レイアウトがいくつかあるときも、用紙に出すのは、開いている1つだけ（替えるのは js/sheet/book.js、タブは place-tabs.js）。
 *  マップフレームの中の地図は、画面の細かさの下絵（Proof。フレームごとに1つ）。レイヤの見た目が変わると、すぐに描き直す。
 *  isActive：選んでいるマップフレームの、中の地図を動かしているか（枠は動かない。ArcGIS Pro の「マップのアクティブ化」と同じ）
 *  知らせる出来事：'place'（マップとレイアウトが切り替わった）、'active'（isActive が変わった）、'details'（パーツの設定を見たい）、'drawn'（パーツの絵を描き直した）
 */
import { Emitter } from '../core/emitter.js';
import { clamp, num } from '../core/format.js';
import { Proof, sheetOf } from '../map/paper.js';
import { borderOf, creditText, drawPart, frameOf, groundOf, placed } from '../sheet/draw.js';
import { extentOf } from '../sheet/sheet.js';
import { canvasOf, mm, PX, svg } from '../sheet/svg.js';
import { $, h } from './dom.js';
import { hold, isGrab } from './hold.js';
import { openMenu } from './menu.js';

const DESK = 26;                       // 用紙のまわりに空ける幅 px
const ZOOMS = [0.1, 8];                // 用紙の表示倍率の範囲（1 で実物大）
const WHEEL = 0.0022, LINE_PX = 18;
const SLACK = 3;                       // これだけ動かしたら、ドラッグとみなす px
const SNAP = 6;                        // 用紙の余白・真ん中・ほかのパーツの端に、ぴったり合わせる近さ px
const SETTLE_MS = 140;                 // 表示倍率を変えたあと、下絵を描き直すまで待つ時間
const FINEST = 4096, MOST_DOTS = 9e6;  // 下絵の、1辺と全体の点の数の上限
const NOTCH = 60;                      // ホイールをこれだけ回すごとに、縮尺を1段変える
const STEPS = [1, 1.2, 1.5, 2, 2.5, 3, 4, 5, 6, 8];      // 切りのよい縮尺の、先頭の数字
const FIT_STEPS = [1, 1.5, 2, 2.5, 3, 4, 5, 6, 8];
const SCALES = [10, 1e7];              // 縮尺の分母の範囲
const LEAST = 4;                       // パーツを小さくできる限度 mm
const LEAST_OF = { map: 15, polygon: 0.5 };                  // ポリゴンは、区切りの線としても使えるように、細くできる
/** つかんで大きさを変えられる所。SCALED は、角を引くと、形を保ったまま大きさが変わる。FLOWING は、高さが中身で決まるので、上下の辺はつかめない */
const SIDES = ['e', 'w'], CORNERS = ['nw', 'ne', 'sw', 'se'], ALL = ['n', 's', ...SIDES, ...CORNERS];
const GRIPS = { map: ALL, polygon: ALL, north: CORNERS, legend: [...SIDES, ...CORNERS], scalebar: [...SIDES, ...CORNERS], text: SIDES, credit: SIDES };
const SCALED = ['legend', 'north', 'scalebar'], FLOWING = ['legend', 'scalebar', 'text', 'credit'];
const HANGING = ['legend', 'scalebar', 'credit'];            // 用紙の下半分にあるときは、高さが変わっても、下の端を動かさないもの
const WRITTEN = ['text', 'credit'];    // ダブルクリックで、文字を直せるもの
const OVER = '.sheet-zoom, .sheet-editor';      // 用紙の上に重ねた、用紙ではないもの
const NUDGES = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };

const HINT_BLANK = 'ツールバーのボタンで、パーツを置きます';
const HINT = 'ドラッグ：パーツを動かす　角・辺：大きさを変える　ダブルクリック：文字を直す・地図を動かす　ホイール：用紙の拡大・縮小';
const HINT_ACTIVE = 'ドラッグ：地図を動かす　ホイール：縮尺を変える　枠の外をクリック・Esc：終わる';

/** value 以上で一番小さい（up）か、value より小さい中で一番大きい、切りのよい縮尺 */
function stepScale(value, up, steps = STEPS) {
  const unit = 10 ** Math.floor(Math.log10(value)), all = [0.1, 1, 10].flatMap((power) => steps.map((step) => +(step * unit * power).toPrecision(6)));
  return up ? all.find((each) => each > value * (1 + 1e-6)) : all.findLast((each) => each < value * (1 - 1e-6));
}
const fitScale = (value) => stepScale(value * (1 - 1e-5), true, FIT_STEPS);

export class LayoutView extends Emitter {
  isOpen = false;
  isActive = false;
  #zoom = 1;                           // 1mm を、何 px で見せるか
  #corner = { x: 0, y: 0 };            // 用紙の左上の、画面の中の位置 px
  #fitted = true;                      // 用紙の全体が入る大きさのままか（窓の大きさが変わったら、合わせ直す）
  #nodes = new Map();                  // パーツの番号 → { node, look（最後に描いたときの中身）, tall（中身に合わせた高さ mm）, size（実際の文字の大きさ pt）, map（マップフレームの下絵） }。下絵 = { proof, shot（いま出している下絵を描いたときの { key, center, scale, w, h }）, stale（描き直しが要るか） }
  #scene = 0;                          // レイヤが変わるたびに増える番号
  #sized = '';                         // 用紙の全体が入る大きさにしたときの、用紙の名前
  #frame = 0;
  #painting = false;
  #again = false;
  #timer = 0;
  #still = false;                      // 書き出している間は、下絵を描かない
  #turned = 0;                         // ホイールを回した量
  #editor = null;                      // 文字を直している欄 { id（パーツの番号）, node, before（直す前の文字） }

  /** map = { view, labels, project }、book：レイアウトの束 */
  constructor(map, book) {
    super();
    const { sheet } = book;
    Object.assign(this, { map, book, sheet });
    this.host = $('layout');
    this.border = h('div.sheet-border');
    this.pile = h('div.sheet-parts');
    this.paper = h('div.sheet-paper', {}, this.border, this.pile);
    this.lines = h('div.sheet-lines');
    this.grips = h('div.sheet-grips', { hidden: true });
    this.percent = h('output');
    const small = (label, title, run) => h('button', { type: 'button', title, onclick: run }, label);
    this.host.append(this.paper, this.lines, this.grips,
      h('div.sheet-banner', {}, '地図を動かしています', h('button', { type: 'button', onclick: () => this.activate(false) }, '終わる')),
      h('div.sheet-zoom', { role: 'group', 'aria-label': '用紙の表示の大きさ' }, small('－', '用紙を小さく表示', () => this.zoomBy(1 / 1.25)), this.percent, small('＋', '用紙を大きく表示', () => this.zoomBy(1.25)), small('全体', '用紙の全体を表示（0）', () => this.fit())));
    this.host.addEventListener('pointerdown', (ev) => this.#press(ev));
    this.host.addEventListener('dblclick', (ev) => this.#double(ev));
    this.host.addEventListener('contextmenu', (ev) => this.#menu(ev));
    this.host.addEventListener('wheel', (ev) => this.#wheel(ev), { passive: false });
    new ResizeObserver(() => { if (this.isOpen) { if (this.#fitted) this.fit(); else this.draw(); } }).observe(this.host);

    sheet.on('change', () => this.draw());
    sheet.on('select', () => { if (this.isActive && sheet.selected?.type !== 'map') this.activate(false); this.draw(); });
    const { project } = map, redraw = () => { this.#scene++; this.draw(); };
    for (const type of ['layers', 'style', 'data', 'crs']) project.on(type, redraw);
    project.on('crs', () => book.forgetPlaces());
    book.on('leave', () => this.#clear());
  }

  get hint() { return this.isActive ? HINT_ACTIVE : this.sheet.parts.length ? HINT : HINT_BLANK; }

  // ---- 切り替え ----

  /** レイアウトの画面にする。id：開くレイアウト（省くと、最後に開いていたもの） */
  show(id = this.book.current.id) {
    this.book.open(id);
    if (this.isOpen) return;
    this.isOpen = true;
    this.host.hidden = false;
    this.map.view.pause(() => {
      this.#nodes.forEach(({ map }) => { if (map) map.stale = true; });
      this.paintMaps();
    });
    this.fit();
    this.emit('place');
  }

  hide() {
    if (!this.isOpen) return;
    this.#closeEditor();
    this.activate(false);
    this.isOpen = false;
    this.host.hidden = true;
    this.#nodes.forEach(({ map }) => {
      if (!map) return;
      map.shot = null;
      map.proof.release();
    });
    this.map.view.pause(null);
    this.emit('place');
  }

  /** 別のレイアウトに替わる前に、いまの用紙の絵を片づける（パーツの番号は、レイアウトごとに付くので、使い回せない）。替わったあとは、用紙の全体を出す */
  #clear() {
    this.#closeEditor();
    this.activate(false);
    this.#nodes.forEach(({ node, map }) => {
      node.remove();
      map?.proof.release();
    });
    this.#nodes.clear();
    this.#fitted = true;
    this.#sized = '';
  }

  /** 書き出している間（on）は、下絵を描くのを休む */
  rest(on) {
    this.#still = on;
    if (!on) this.paintMaps();
  }

  // ---- マップフレームに映す場所（操作の相手は、いつも sheet.map） ----

  /** まだ場所の決まっていないマップフレームに、「マップ」で見えている所を映す */
  #aim() {
    const { sheet, map: { project } } = this;
    if (!project.layers.length || !project.epsg) return;
    for (const part of sheet.maps) if (!part.center) sheet.aim(part, this.#fitTo(this.#seen(), part));
  }

  /** 「マップ」で見えている範囲のうち、データのある所 [西, 南, 東, 北]（背景図だけのときは、見えている範囲そのもの） */
  #seen() {
    const { view: { rig }, project } = this.map, { target: { e, n }, metersPerPixel, width, height } = rig, wide = width * metersPerPixel / 2, tall = height * metersPerPixel / 2;
    const seen = [e - wide, n - tall, e + wide, n + tall], data = project.extent();
    if (!data || project.layers.some((layer) => layer.type === 'tile' && layer.shown)) return seen;
    const both = seen.map((value, i) => Math[i < 2 ? 'max' : 'min'](value, data[i]));
    return both[0] < both[2] && both[1] < both[3] ? both : data;
  }

  /** 範囲が、マップフレーム part に入る、切りのよい縮尺と真ん中 */
  #fitTo([west, south, east, north], { w, h: tall } = this.sheet.map) {
    return { center: [(west + east) / 2, (south + north) / 2], scale: clamp(fitScale(Math.max((east - west) / w, (north - south) / tall, 0.01) * 1000), ...SCALES) };
  }

  /** 「マップ」で見えている所を、マップフレームに映す */
  followMap() { this.sheet.change(this.sheet.map, this.#fitTo(this.#seen())); }
  /** 表示しているデータの全体を、マップフレームに入れる */
  showAll() { this.sheet.change(this.sheet.map, this.#fitTo(this.map.project.extent() ?? this.#seen())); }

  /** 縮尺を 1:scale にする。at：動かさない地点 [東, 北]（なければ、枠の真ん中） */
  setScale(scale, at = null) {
    const { map } = this.sheet, next = clamp(scale, ...SCALES), ratio = next / map.scale, center = at ? map.center.map((value, i) => at[i] + (value - at[i]) * ratio) : map.center;
    this.sheet.change(map, { scale: next, center }, 'scale');
  }

  /** マップフレームの中の地図を、動かせるようにする・終える */
  activate(on) {
    const { sheet } = this, next = on && !!sheet.map?.center;
    if (next === this.isActive) return;
    this.isActive = next;
    if (next) sheet.select(sheet.map);
    this.draw();
    this.emit('active');
  }

  // ---- 用紙の表示 ----

  /** 用紙の全体が入るようにする */
  fit() {
    const { clientWidth: wide, clientHeight: tall } = this.host, [w, height] = this.sheet.size;
    if (!wide || !tall) return;
    this.#zoom = Math.max(ZOOMS[0] / PX, Math.min((wide - DESK * 2) / w, (tall - DESK * 2) / height));
    this.#corner = { x: (wide - w * this.#zoom) / 2, y: (tall - height * this.#zoom) / 2 };
    this.#fitted = true;
    this.#sized = this.sheet.name;
    this.draw();
    this.#paintSoon();
  }

  /** 画面の点（省くと真ん中）を動かさずに、用紙の表示を factor 倍にする */
  zoomBy(factor, x = this.host.clientWidth / 2, y = this.host.clientHeight / 2) {
    const next = clamp(this.#zoom * factor, ZOOMS[0] / PX, ZOOMS[1] / PX), ratio = next / this.#zoom;
    this.#corner = { x: x - (x - this.#corner.x) * ratio, y: y - (y - this.#corner.y) * ratio };
    this.#zoom = next;
    this.#fitted = false;
    this.draw();
    this.#paintSoon();
  }

  /** 画面の点 → 用紙の上の位置 mm */
  #toPaper(ev) {
    const { left, top } = this.host.getBoundingClientRect();
    return { x: (ev.clientX - left - this.#corner.x) / this.#zoom, y: (ev.clientY - top - this.#corner.y) / this.#zoom };
  }

  /** 用紙の上の位置 → 地図の地点 [東, 北] */
  #toGround({ x, y }) {
    const { x: left, y: top, w, h: tall, center: [e, n], scale } = this.sheet.map;
    return [e + (x - left - w / 2) * scale / 1000, n - (y - top - tall / 2) * scale / 1000];
  }

  // ---- 描く ----

  draw() {
    if (!this.isOpen) return;
    this.#frame ||= requestAnimationFrame(() => { this.#frame = 0; if (this.isOpen) this.#render(); });
  }

  #render() {
    const { sheet, paper, border, pile } = this, [w, tall] = sheet.size, zoom = this.#zoom;
    const place = (node, x, y, wide, high) => Object.assign(node.style, { left: `${x}px`, top: `${y}px`, width: `${wide}px`, height: `${high}px` });
    if (this.#fitted && this.#sized !== sheet.name) { this.fit(); return; }        // 用紙の大きさか向き、または、レイアウトが替わった
    this.#aim();
    place(paper, this.#corner.x, this.#corner.y, w * zoom, tall * zoom);
    const { margin, parts, selected } = sheet, line = borderOf(sheet);
    border.replaceChildren(canvasOf(w, tall, line ? placed(line, frameOf(line, line.h)) : parts.length && svg('rect', { x: margin, y: margin, width: w - margin * 2, height: tall - margin * 2, class: 'sheet-guide' })));      // 余白の目安の線は、白紙には出さない

    const kept = new Set(parts.map(({ id }) => id));
    let isRedrawn = false;
    for (const [id, { node, map }] of this.#nodes) {
      if (kept.has(id)) continue;
      node.remove();
      map?.proof.release();
      this.#nodes.delete(id);
    }
    parts.forEach((part, i) => {
      if (this.#drawOne(part)) isRedrawn = true;
      const { node } = this.#nodes.get(part.id);
      node.classList.toggle('moving', this.isActive && part === sheet.map);
      place(node, part.x * zoom, part.y * zoom, part.w * zoom, part.h * zoom);
      if (pile.children[i] !== node) pile.insertBefore(node, pile.children[i] ?? null);
      this.#placeMap(part);
    });

    this.host.classList.toggle('active', this.isActive);
    this.percent.textContent = `${Math.round(zoom * PX * 100)}%`;
    this.grips.hidden = !selected;
    if (selected) {
      place(this.grips, this.#corner.x + selected.x * zoom, this.#corner.y + selected.y * zoom, selected.w * zoom, selected.h * zoom);
      const names = this.isActive ? [] : GRIPS[selected.type];
      if (this.grips.dataset.names !== names.join()) {
        this.grips.dataset.names = names.join();
        this.grips.replaceChildren(...names.map((name) => Object.assign(h(`span.sheet-grip.grip-${name}`), { grip: name })));
      }
    }
    if (this.#editor) this.#placeEditor();
    if (!isRedrawn) return;
    this.paintMaps();
    this.emit('drawn');
  }

  /** パーツの絵を、変わっていれば描き直す → 描き直したか。高さが中身で決まるパーツは、その高さも合わせる */
  #drawOne(part) {
    const { sheet, map: { project } } = this, { id, type } = part;
    if (!this.#nodes.has(id)) this.#nodes.set(id, { node: Object.assign(h(`div.sheet-part.is-${type}`), { partId: id }), look: '', map: type === 'map' ? { proof: new Proof(this.map), shot: null, stale: true } : null });
    const made = this.#nodes.get(id), { x, y, h: height, ...rest } = part, isFlowing = FLOWING.includes(type), target = 'target' in part ? sheet.targetOf(part) : null;
    const look = JSON.stringify([rest, !isFlowing && height, this.#scene, sheet.size, target && [target.scale, type === 'legend' && extentOf(target)]]), isChanged = made.look !== look;
    if (isChanged) {
      const { height: needed, ink, size } = drawPart(part, { project, sheet, drafting: true });
      Object.assign(made, { look, size, tall: +needed.toFixed(2) });
      const art = (...nodes) => canvasOf(part.w, made.tall, nodes);
      made.node.classList.toggle('hollow', type === 'polygon' && !part.ground);
      made.node.replaceChildren(...(type === 'map' ? [h('div.sheet-map', {}, part.center ? made.map.proof.canvas : h('p', {}, 'データがありません')), art(frameOf(part, made.tall))]
        : [art(groundOf(part, made.tall), ink, frameOf(part, made.tall)), ...(type === 'polygon' ? ALL.slice(0, 4).map((side) => h(`span.sheet-side.side-${side}`)) : [])]));
    }
    if (HANGING.includes(type) && part.h !== made.tall && y + height / 2 > sheet.size[1] / 2) part.y = +Math.max(0, y + height - made.tall).toFixed(2);
    part.h = made.tall;
    return isChanged;
  }

  /** 選んだパーツの文字が、枠に収まるように小さくなっているなら、実際の大きさ pt（なっていなければ null） */
  shrunkSize(part) {
    const { size } = this.#nodes.get(part.id) ?? {};
    return size && size < part.size - 0.05 ? size : null;
  }

  // ---- マップフレームの下絵 ----

  #paintSoon() {
    clearTimeout(this.#timer);
    this.#timer = setTimeout(() => this.paintMaps(), SETTLE_MS);
  }

  /** マップフレーム part の場所と大きさと、下絵を描く細かさ（用紙 1mm あたりの点の数） */
  #shapeOf({ center, scale, w, h: tall }) {
    const dots = Math.min(this.#zoom * devicePixelRatio, FINEST / Math.max(w, tall), Math.sqrt(MOST_DOTS / (w * tall)));
    return { key: JSON.stringify([center, scale, w, tall, dots]), center, scale, w, h: tall, dots };
  }

  /** 描き直しの要る下絵を、描き直す。描いている間にまた頼まれたら、終わってからもう一度調べる */
  async paintMaps() {
    if (this.#painting) { this.#again = true; return; }
    this.#painting = true;
    try {
      do {
        this.#again = false;
        for (const { id } of this.sheet.maps) {
          const part = this.sheet.find(id), extent = part && extentOf(part), map = this.#nodes.get(id)?.map;
          if (!this.isOpen || this.#still || !extent || !map) continue;
          const shape = this.#shapeOf(part);
          if (!map.stale && map.shot?.key === shape.key) continue;
          map.stale = false;
          await map.proof.paint(sheetOf(extent, shape.scale, shape.dots * 25.4));
          map.shot = shape;
          const now = this.sheet.find(id);
          if (now) this.#placeMap(now);
        }
      } while (this.#again);
    } catch (error) {
      console.error(error);
    } finally {
      this.#painting = false;
    }
  }

  /** 下絵を、いまのマップフレームに合わせて置く。描き直すまでの間は、前の下絵をずらしたり伸ばしたりして見せる */
  #placeMap(part) {
    const map = this.#nodes.get(part.id)?.map;
    if (!map) return;
    const { shot, proof: { canvas } } = map;
    canvas.hidden = !shot || !part.center;
    if (canvas.hidden) return;
    const ratio = shot.scale / part.scale, w = shot.w * ratio, tall = shot.h * ratio, mm = 1000 / part.scale;
    const x = part.w / 2 - w / 2 + (shot.center[0] - part.center[0]) * mm, y = part.h / 2 - tall / 2 - (shot.center[1] - part.center[1]) * mm;
    Object.assign(canvas.style, { left: `${x / part.w * 100}%`, top: `${y / part.h * 100}%`, width: `${w / part.w * 100}%`, height: `${tall / part.h * 100}%` });
  }

  // ---- マウス・指の操作 ----

  /** 画面の部品 → その下のパーツ */
  #partOf(target) {
    const id = target.closest('.sheet-part')?.partId;
    return this.sheet.find(id);
  }

  #press(ev) {
    if (ev.target.closest(OVER)) return;
    this.#closeEditor();
    if (!isGrab(ev)) return;
    ev.preventDefault();
    document.activeElement?.blur();
    const { sheet } = this, { selected } = sheet, part = ev.target.grip ? selected : this.#partOf(ev.target);
    if (this.isActive) {
      if (part && part === sheet.map) { this.#panMap(ev); return; }
      this.activate(false);
    }
    if (ev.target.grip) { this.#resize(ev, selected, ev.target.grip); return; }
    sheet.select(part);
    if (part) this.#move(ev, part); else this.#panPaper(ev);
  }

  /** 用紙の見える所を動かす */
  #panPaper(start) {
    const { x, y } = this.#corner;
    hold(start, { slack: SLACK, move: (ev) => {
      this.#corner = { x: x + ev.clientX - start.clientX, y: y + ev.clientY - start.clientY };
      this.#fitted = false;
      this.draw();
    } });
  }

  /** 枠はそのままで、中の地図を動かす */
  #panMap(start) {
    const { sheet, sheet: { map } } = this, { center: [e, n], scale } = map, meters = scale / 1000 / this.#zoom, key = {};
    hold(start, {
      slack: SLACK, begin: () => this.host.classList.add('panning'),
      move: (ev) => sheet.change(sheet.map, { center: [e - (ev.clientX - start.clientX) * meters, n + (ev.clientY - start.clientY) * meters] }, key),
      done: (placed) => { this.host.classList.remove('panning'); if (!placed) sheet.change(sheet.map, { center: [e, n] }, key); },
    });
  }

  /** ぴったり合わせる相手の線 { x: [mm…], y: [mm…] }：用紙の余白と真ん中、ほかのパーツの端と真ん中 */
  #guides(part) {
    const { sheet: { size, margin, parts } } = this, others = parts.filter((other) => other !== part);
    return Object.fromEntries([['x', 'w', 0], ['y', 'h', 1]].map(([at, long, k]) => [at, [margin, size[k] / 2, size[k] - margin, ...others.flatMap((other) => [other[at], other[at] + other[long] / 2, other[at] + other[long]])]]));
  }

  /** 位置 spots（mm）のどれかが、線 guides に近ければ、そこまでのずれと、合った線を返す */
  #snap(spots, guides) {
    let best = null;
    for (const spot of spots) for (const line of guides) if (Math.abs(line - spot) * this.#zoom < Math.min(SNAP, Math.abs(best?.shift ?? Infinity) * this.#zoom)) best = { shift: line - spot, line };
    return best ?? { shift: 0, line: null };
  }

  /** 合った線を、画面に出す（なければ消す） */
  #showLines(x = null, y = null) {
    const { x: left, y: top } = this.#corner, zoom = this.#zoom;
    this.lines.replaceChildren(...(x === null ? [] : [h('span.sheet-line.upright', { style: `left: ${left + x * zoom}px` })]), ...(y === null ? [] : [h('span.sheet-line', { style: `top: ${top + y * zoom}px` })]));
  }

  #move(start, part) {
    const { sheet } = this, { x, y, w, h: tall, id } = part, guides = this.#guides(part), key = {}, [width, height] = sheet.size, now = () => sheet.find(id);
    hold(start, {
      slack: SLACK,
      move: (ev) => {
        const at = [x + (ev.clientX - start.clientX) / this.#zoom, y + (ev.clientY - start.clientY) / this.#zoom];
        const across = this.#snap([at[0], at[0] + w / 2, at[0] + w], guides.x), down = this.#snap([at[1], at[1] + tall / 2, at[1] + tall], guides.y);
        sheet.change(now(), { x: clamp(at[0] + across.shift, LEAST - w, width - LEAST), y: clamp(at[1] + down.shift, LEAST - tall, height - LEAST) }, key);
        this.#showLines(across.line, down.line);
      },
      done: (placed) => { this.#showLines(); if (!placed) sheet.change(now(), { x, y }, key); },
    });
  }

  #resize(start, part, grip) {
    const { sheet } = this, { x, y, w, h: tall, size, id, type } = part, guides = this.#guides(part), key = {}, now = () => sheet.find(id), least = LEAST_OF[type] ?? LEAST;
    const west = grip.includes('w'), north = grip.includes('n'), wide = west || grip.includes('e'), high = north || grip.includes('s');
    hold(start, {
      slack: 1,
      move: (ev) => {
        const dx = (ev.clientX - start.clientX) / this.#zoom, dy = (ev.clientY - start.clientY) / this.#zoom;
        if (SCALED.includes(type) && high) {                       // 角：形を保ったまま、文字ごと大きさを変える
          const ratio = clamp(Math.max((w + (west ? -dx : dx)) / w, (tall + (north ? -dy : dy)) / tall), Math.max(least / Math.min(w, tall), size ? 4 / size : 0), size ? 72 / size : 20);
          const next = { w: w * ratio, h: tall * ratio };
          sheet.change(now(), { ...next, x: west ? x + w - next.w : x, y: north ? y + tall - next.h : y, ...(size && { size: size * ratio }) }, key);
          return;
        }
        const next = {}, lines = [null, null];
        if (wide) {
          const edge = (west ? x : x + w) + dx, { shift, line } = this.#snap([edge], guides.x), at = west ? Math.min(edge + shift, x + w - least) : Math.max(edge + shift, x + least);
          Object.assign(next, west ? { x: at, w: x + w - at } : { w: at - x });
          lines[0] = line;
        }
        if (high) {
          const edge = (north ? y : y + tall) + dy, { shift, line } = this.#snap([edge], guides.y), at = north ? Math.min(edge + shift, y + tall - least) : Math.max(edge + shift, y + least);
          Object.assign(next, north ? { y: at, h: y + tall - at } : { h: at - y });
          lines[1] = line;
        }
        sheet.change(now(), next, key);
        this.#showLines(...lines);
      },
      done: (placed) => { this.#showLines(); if (!placed) sheet.change(now(), { x, y, w, h: tall, ...(size && { size }) }, key); },
    });
  }

  #double(ev) {
    if (ev.target.closest(OVER)) return;
    const part = this.#partOf(ev.target) ?? (ev.target.grip ? this.sheet.selected : null);
    if (part?.type === 'map') this.activate(!this.isActive);
    else if (WRITTEN.includes(part?.type)) this.editText(part);
    else if (part) this.emit('details');
  }

  #menu(ev) {
    if (ev.target.closest(OVER)) return;
    ev.preventDefault();
    const { sheet } = this, part = this.#partOf(ev.target) ?? (ev.target.grip ? sheet.selected : null), raise = (label, icon, step) => ({ label, icon, disabled: !sheet.canRaise(part, step), run: () => sheet.raise(part, step) });
    if (!part || this.isActive) return;
    sheet.select(part);
    openMenu([
      ...(part.type === 'map' ? [{ label: '地図を動かす', icon: 'panMap', disabled: !part.center, run: () => this.activate(true) }] : WRITTEN.includes(part.type) ? [{ label: '文字を直す', icon: 'rename', run: () => this.editText(part) }] : []),
      { label: 'パーツの設定', icon: 'properties', run: () => this.emit('details') }, null,
      raise('最前面へ', 'moveTop', Infinity), raise('1つ前面へ', 'raise', 1), raise('1つ背面へ', 'lower', -1), raise('最背面へ', 'moveBottom', -Infinity), null,
      { label: 'パーツを削除', icon: 'trash', key: 'Delete', run: () => sheet.remove(part) },
    ], ev.clientX, ev.clientY);
  }

  #wheel(ev) {
    if (ev.target.closest('.sheet-editor')) return;
    ev.preventDefault();
    const delta = ev.deltaY * (ev.deltaMode ? LINE_PX : 1) * (ev.ctrlKey ? 5 : 1), { left, top } = this.host.getBoundingClientRect();
    if (!this.isActive || this.#partOf(ev.target) !== this.sheet.map) { this.zoomBy(Math.exp(clamp(-delta * WHEEL, -1, 1)), ev.clientX - left, ev.clientY - top); return; }
    this.#turned = Math.sign(this.#turned) === -Math.sign(delta) ? delta : this.#turned + delta;
    if (Math.abs(this.#turned) < NOTCH) return;
    const { scale } = this.sheet.map;
    this.setScale(stepScale(scale, this.#turned > 0), this.#toGround(this.#toPaper(ev)));
    this.#turned = 0;
  }

  /** キー操作 → 使ったか */
  key(ev) {
    const { sheet, sheet: { selected, map } } = this, [x, y] = NUDGES[ev.key] ?? [];
    if (ev.key === 'Escape') {
      if (this.isActive) this.activate(false); else if (selected) sheet.select(null); else return false;
      return true;
    }
    if (x === undefined || !selected || ev.ctrlKey || ev.metaKey) return false;
    const step = ev.shiftKey ? 10 : 1;
    if (this.isActive) sheet.change(map, { center: [map.center[0] + x * step * map.scale / 1000, map.center[1] - y * step * map.scale / 1000] }, 'pan');
    else sheet.change(selected, { x: +(selected.x + x * step).toFixed(2), y: +(selected.y + y * step).toFixed(2) }, 'nudge');
    return true;
  }

  // ---- 文字をその場で直す ----

  /** 出典情報は、いま出ている文から直し始める（直すと、自動の文ではなくなる） */
  editText(part) {
    this.#closeEditor();
    const node = h('textarea.sheet-editor', { value: part.type === 'credit' ? creditText(part, this.map.project) : part.text, 'aria-label': '文字', spellcheck: false, placeholder: '文字を入力' });
    node.addEventListener('keydown', (ev) => {
      ev.stopPropagation();
      if (ev.isComposing || (ev.key !== 'Escape' && !(ev.key === 'Enter' && (ev.ctrlKey || ev.metaKey)))) return;
      ev.preventDefault();
      this.#closeEditor();
    });
    node.addEventListener('blur', () => this.#closeEditor());
    this.#editor = { id: part.id, node, before: node.value };
    this.sheet.select(part);
    this.host.append(node);
    this.#placeEditor();
    this.draw();
    node.focus();
    node.select();
  }

  #placeEditor() {
    const { id, node } = this.#editor, part = this.sheet.find(id), zoom = this.#zoom;
    if (!part) { this.#closeEditor(); return; }
    const size = Math.max(12, mm(part.size) * zoom);
    Object.assign(node.style, { left: `${this.#corner.x + part.x * zoom}px`, top: `${this.#corner.y + part.y * zoom}px`, width: `${Math.max(120, part.w * zoom)}px`, height: `${Math.max(part.h * zoom, size * 1.4 + 6)}px`, fontSize: `${size}px`, fontWeight: part.bold ? 'bold' : '', textAlign: part.align });
  }

  /** 直した文字を、パーツに入れて終わる */
  #closeEditor() {
    if (!this.#editor) return;
    const { id, node, before } = this.#editor, part = this.sheet.find(id);
    this.#editor = null;
    if (part && node.value !== before) this.sheet.change(part, { text: node.value, ...(part.type === 'credit' && { own: true }) });
    node.remove();
    this.draw();
  }

  /** 縮尺の文字（「1:2,500」） */
  get scaleText() { return this.sheet.map?.center ? `1:${num(this.sheet.map.scale)}` : ''; }
}
