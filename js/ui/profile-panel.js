/**
 * 断面図パネル：縦と横の縮尺が同じ（1:1）断面図。斜面の角度が、実際のまま見える。
 *  茶色が地面（DEM）、緑が木（DCM・DSM があるとき）。マウスを動かすと、地図の同じ場所に印が出る。
 */
import { gradient } from '../analysis/measure.js';
import { Profile } from '../analysis/profile.js';
import { clamp, num, short } from '../core/format.js';
import { chooseTarget, writeTarget } from '../io/save-file.js';
import { PROFILE_STYLE, SPOT_STYLE } from '../map/mark-styles.js';
import { copyRows } from './clipboard.js';
import { segmented } from './dialog.js';
import { h } from './dom.js';

const RATIOS = [[1, '1:1（実際の角度）'], [2, '高さ×2'], [5, '高さ×5']];
const PAD = { left: 58, right: 16, top: 14, bottom: 30 };        // 目盛りを書く余白 px
const GRID_PX = 46;                                              // 目盛りの間隔のめやす
const COLORS = { ground: '#a5784f', soil: '#c9a57d', edge: '#5f3d1f', tree: '#4d9149', treeEdge: '#256130', grid: '#dfe4de', text: '#4b5a52', cursor: '#ff3b00' };

/** 1・2・5 の付く、切りのよい間隔 */
function niceStep(least) {
  const unit = 10 ** Math.floor(Math.log10(least));
  return [1, 2, 5, 10].map((k) => k * unit).find((step) => step >= least);
}

export class ProfilePanel {
  title = '断面図';
  #profile = null;
  #name = '';
  #ratio = 1;
  #scale = 1;                          // 1m が何 px か（横）
  #origin = { x: 0, z: 0 };            // 図の左端の距離 m・下端の標高 m
  #cursor = null;                      // カーソルのある距離 m

  /** onDraw()：地図に断面の線を描き始めるとき */
  constructor(project, view, results, onDraw) {
    Object.assign(this, { project, view, results });
    this.canvas = h('canvas.profile-canvas', { tabIndex: 0, 'aria-label': '断面図' });
    this.readout = h('p.profile-readout', { role: 'status' });
    this.empty = h('p.small');
    this.ratios = segmented('縦横の比', RATIOS, (ratio) => { this.#ratio = ratio; this.fit(); });
    this.fromSelection = h('button', { type: 'button', onclick: () => this.showSelection() }, '選んだ線');
    this.node = h('div.profile', {},
      h('div.panel-tools', {}, this.fromSelection, h('button', { type: 'button', onclick: onDraw }, '線を描く…'), h('span.gap'), this.ratios.node,
        h('button', { type: 'button', onclick: () => this.fit() }, '全体'),
        h('button', { type: 'button', onclick: () => this.#copy() }, '値をコピー'),
        h('button', { type: 'button', onclick: () => this.#savePicture() }, '画像で保存…')),
      this.readout, h('div.profile-stage', {}, this.canvas, this.empty));
    this.#listen();
  }

  #listen() {
    const { canvas, project, results } = this;
    new ResizeObserver(() => this.fit()).observe(canvas.parentElement);
    const locate = (ev) => { const box = canvas.getBoundingClientRect(); return [ev.clientX - box.left, ev.clientY - box.top]; };
    let hold = null;                     // つかんでいる位置
    const release = ({ pointerId }) => {
      hold = null;
      if (canvas.hasPointerCapture(pointerId)) canvas.releasePointerCapture(pointerId);
    };
    canvas.addEventListener('pointerdown', (ev) => { canvas.setPointerCapture(ev.pointerId); hold = locate(ev); });
    canvas.addEventListener('pointermove', (ev) => {
      const [x, y] = locate(ev);
      if (ev.pointerType !== 'touch' && !ev.buttons) release(ev);        // 離した知らせが届かなかったとき
      if (hold) {
        this.#origin.x -= (x - hold[0]) / this.#scale;
        this.#origin.z += (y - hold[1]) / (this.#scale * this.#ratio);
        hold = [x, y];
      }
      this.#point(this.#origin.x + (x - PAD.left) / this.#scale);
    });
    for (const type of ['pointerup', 'pointercancel']) canvas.addEventListener(type, release);
    canvas.addEventListener('pointerleave', () => this.#point(null));
    canvas.addEventListener('wheel', (ev) => {
      ev.preventDefault();
      const [x, y] = locate(ev), factor = Math.exp(clamp(-ev.deltaY * 0.0022, -1, 1)), next = clamp(this.#scale * factor, 1e-3, 400), low = canvas.clientHeight - PAD.bottom;
      this.#origin.x += (x - PAD.left) * (1 / this.#scale - 1 / next);
      this.#origin.z += (low - y) * (1 / this.#scale - 1 / next) / this.#ratio;
      this.#scale = next;
      this.#draw();
    }, { passive: false });
    canvas.addEventListener('keydown', (ev) => {
      const step = { ArrowLeft: -1, ArrowRight: 1 }[ev.key];
      if (!step || !this.#profile) return;
      ev.preventDefault();
      this.#point(clamp((this.#cursor ?? 0) + step * (ev.shiftKey ? 10 : 1), 0, this.#profile.length));
    });
    project.on('ground', () => this.#recalculate());
    project.on('style', (layer) => { if (project.woods.includes(layer)) this.#recalculate(); });
    project.on('crs', () => this.clear());
    for (const type of ['change', 'found']) results.on(type, () => this.#syncButtons());
    this.#syncButtons();
    this.#showEmpty();
  }

  /** 選んでいる線。なければ、地物情報で見ている線 { layer, feature } */
  get #chosenLine() {
    const { found, selection: { layer, current } } = this.results;
    return [{ layer, feature: current }, found].find((target) => target?.layer?.geometry === 'line' && target.feature?.shape);
  }

  #syncButtons() { this.fromSelection.disabled = !this.#chosenLine; }

  /** 選んでいる線の断面図にする → できたか */
  showSelection() {
    const chosen = this.#chosenLine;
    if (chosen) this.show(chosen.feature.shape[0], `${chosen.layer.name} ${chosen.layer.features.indexOf(chosen.feature) + 1} 番`);
    return !!chosen;
  }

  /** 断面を調べる */
  #cut(line) {
    const { project } = this;
    return new Profile(line, project.terrain, (e, n) => project.treeAt(e, n));
  }

  /** line：地図の座標の折れ線 */
  show(line, name) {
    this.#name = name;
    this.#profile = this.#cut(line);
    this.view.mark('profile', { geometry: 'line', features: [{ shape: [line] }], style: PROFILE_STYLE });
    this.fit();
  }

  clear() {
    this.#profile = null;
    this.view.mark('profile', null);
    this.#point(null);
    this.#showEmpty();
  }

  #recalculate() {
    if (!this.#profile) return;
    this.#profile = this.#cut(this.#profile.line);
    this.#draw();
  }

  /** 全体が入る大きさにする（縦横の比はそのまま） */
  fit() {
    const profile = this.#profile, { clientWidth: width, clientHeight: height } = this.canvas.parentElement;
    if (!width || !height) return;
    if (profile?.hasGround) {
      const wide = Math.max(20, width - PAD.left - PAD.right), tall = Math.max(20, height - PAD.top - PAD.bottom), rise = Math.max(1, profile.high - profile.low) * 1.08;
      this.#scale = Math.min(wide / profile.length, tall / (rise * this.#ratio));
      this.#origin = { x: (profile.length - wide / this.#scale) / 2, z: (profile.high + profile.low) / 2 - tall / (this.#scale * this.#ratio) / 2 };
    }
    this.#draw();
  }

  /** カーソルを距離 d の所に置き、地図にも印を出す（null で消す） */
  #point(d) {
    const profile = this.#profile;
    this.#cursor = d !== null && profile && d >= 0 && d <= profile.length ? d : null;
    this.view.mark('profileSpot', this.#cursor === null ? null : { geometry: 'point', features: [{ shape: [profile.placeAt(this.#cursor)] }], style: SPOT_STYLE });
    this.#draw();
  }

  #showEmpty() {
    const profile = this.#profile;
    this.empty.hidden = !!profile?.hasGround;
    this.empty.textContent = profile ? '線の下に DEM がありません。' : '地図で線を選ぶか、「線を描く…」で線を引いてください。';
    this.canvas.hidden = !profile?.hasGround;
  }

  // ---- 描画 ----

  #draw() {
    this.#showEmpty();
    this.ratios.sync(this.#ratio);
    const profile = this.#profile, { canvas } = this;
    this.readout.textContent = profile?.hasGround ? this.#describe() : '';
    if (!profile?.hasGround) return;
    const { clientWidth: width, clientHeight: height } = canvas.parentElement, dpr = window.devicePixelRatio;
    if (canvas.width !== Math.round(width * dpr) || canvas.height !== Math.round(height * dpr)) Object.assign(canvas, { width: Math.round(width * dpr), height: Math.round(height * dpr) });
    const context = canvas.getContext('2d');
    context.setTransform(dpr, 0, 0, dpr, 0, 0);
    this.#paint(context, width, height, this.#cursor);
  }

  #describe() {
    const profile = this.#profile, step = niceStep(GRID_PX / this.#scale);
    if (this.#cursor === null) {
      return `${this.#name}　DEM：${this.project.terrain.name}　水平距離 ${num(profile.length, 2)} m・斜距離 ${num(profile.along.at(-1), 2)} m　／　1マス ${short(step)} m 四方${this.#ratio > 1 ? `（高さを ${this.#ratio} 倍に強調。角度は実際と違います）` : ''}`;
    }
    const at = profile.at(this.#cursor), grade = Number.isFinite(at.grade) ? gradient(at.grade) : null;
    return [`水平距離 ${num(at.distance, 1)} m`, `斜距離 ${num(at.along, 1)} m`, `標高 ${Number.isFinite(at.ground) ? `${num(at.ground, 2)} m` : '—'}`,
      `勾配 ${grade ? `${num(grade.degree, 1)}°（${num(grade.percent)}%）` : '—'}`, profile.hasTree ? `樹高 ${num(at.tree, 1)} m` : ''].filter(Boolean).join('　');
  }

  /** width × height px の図を描く。cursor：縦線を引く距離 m（null なら引かない） */
  #paint(context, width, height, cursor) {
    const profile = this.#profile, scaleX = this.#scale, scaleY = scaleX * this.#ratio, origin = this.#origin;
    const right = width - PAD.right, bottom = height - PAD.bottom;
    const X = (d) => PAD.left + (d - origin.x) * scaleX, Y = (z) => bottom - (z - origin.z) * scaleY;
    context.fillStyle = '#fff';
    context.fillRect(0, 0, width, height);

    // 目盛り：縦も横も同じ長さ（m）ごとに引くので、1:1 では正方形のマスになる
    const step = niceStep(GRID_PX / scaleX), digits = step < 1 ? 1 : 0;
    context.font = `12px ${getComputedStyle(document.body).fontFamily}`;
    context.lineWidth = 1;
    context.strokeStyle = COLORS.grid;
    context.fillStyle = COLORS.text;
    const line = (x0, y0, x1, y1) => { context.beginPath(); context.moveTo(x0, y0); context.lineTo(x1, y1); context.stroke(); };
    context.textAlign = 'center';
    context.textBaseline = 'top';
    for (let d = Math.ceil(origin.x / step) * step; X(d) <= right; d += step) {
      line(X(d), PAD.top, X(d), bottom);
      context.fillText(num(d, digits), X(d), bottom + 5);
    }
    context.textAlign = 'right';
    context.textBaseline = 'middle';
    const skip = Math.max(1, Math.ceil(16 / (step * scaleY)));
    for (let k = Math.ceil(origin.z / step); Y(k * step) >= PAD.top; k++) {
      line(PAD.left, Y(k * step), right, Y(k * step));
      if (k % skip === 0) context.fillText(num(k * step, digits), PAD.left - 6, Y(k * step));
    }
    context.fillText('m', right + 12, bottom + 11);

    context.save();
    context.beginPath();
    context.rect(PAD.left, PAD.top, right - PAD.left, bottom - PAD.top);
    context.clip();
    for (const [from, to] of this.#runs()) {
      const outline = (list) => { for (let i = from; i <= to; i++) context.lineTo(X(profile.distance[i]), Y(list(i))); };
      const back = (list) => { for (let i = to; i >= from; i--) context.lineTo(X(profile.distance[i]), Y(list(i))); };
      const ground = (i) => profile.ground[i], top = (i) => profile.ground[i] + profile.tree[i];
      if (profile.hasTree) {
        context.beginPath();
        outline(top);
        back(ground);
        context.closePath();
        const shade = context.createLinearGradient(0, Y(profile.high), 0, Y(profile.low));
        shade.addColorStop(0, '#6fb45f');
        shade.addColorStop(1, COLORS.tree);
        context.fillStyle = shade;
        context.fill();
        context.beginPath();
        outline(top);
        context.strokeStyle = COLORS.treeEdge;
        context.lineWidth = 1.2;
        context.stroke();
      }
      context.beginPath();
      outline(ground);
      context.lineTo(X(profile.distance[to]), bottom + 2);
      context.lineTo(X(profile.distance[from]), bottom + 2);
      context.closePath();
      const soil = context.createLinearGradient(0, PAD.top, 0, bottom);
      soil.addColorStop(0, COLORS.ground);
      soil.addColorStop(1, COLORS.soil);
      context.fillStyle = soil;
      context.fill();
      context.beginPath();
      outline(ground);
      context.strokeStyle = COLORS.edge;
      context.lineWidth = 2;
      context.stroke();
    }
    // 折れ点
    context.setLineDash([3, 4]);
    context.strokeStyle = COLORS.edge;
    context.lineWidth = 1;
    for (const d of profile.corners.slice(1, -1)) line(X(d), PAD.top, X(d), bottom);
    context.setLineDash([]);
    if (cursor !== null) {
      const { ground, tree } = profile.at(cursor);
      context.strokeStyle = COLORS.cursor;
      line(X(cursor), PAD.top, X(cursor), bottom);
      context.fillStyle = COLORS.cursor;
      for (const z of tree > 0 ? [ground, ground + tree] : [ground]) { context.beginPath(); context.arc(X(cursor), Y(z), 4, 0, Math.PI * 2); context.fill(); }
    }
    context.restore();
    context.strokeStyle = COLORS.text;
    context.strokeRect(PAD.left, PAD.top, right - PAD.left, bottom - PAD.top);
  }

  /** 標高のある所が続く区間 [始まりの番号, 終わりの番号] */
  #runs() {
    const { ground } = this.#profile, runs = [];
    for (let i = 0, start = -1; i <= ground.length; i++) {
      const has = Number.isFinite(ground[i]);
      if (has && start < 0) start = i;
      if (!has && start >= 0) { if (i - start > 1) runs.push([start, i - 1]); start = -1; }
    }
    return runs;
  }

  #copy() {
    const profile = this.#profile;
    if (!profile?.hasGround) return;
    copyRows([['水平距離_m', '斜距離_m', '東_X', '北_Y', '標高_m', ...(profile.hasTree ? ['樹高_m'] : [])], ...profile.distance.map((d, i) => {
      const [e, n] = profile.placeAt(d), z = profile.ground[i];
      return [d.toFixed(2), profile.along[i].toFixed(2), e.toFixed(3), n.toFixed(3), Number.isFinite(z) ? z.toFixed(3) : '', ...(profile.hasTree ? [profile.tree[i].toFixed(2)] : [])];
    })]);
  }

  async #savePicture() {
    if (!this.#profile?.hasGround) return;
    const { clientWidth: width, clientHeight: height } = this.canvas, sharp = 2, title = 22;
    const target = await chooseTarget(`断面図_${this.#name}`, '画像（PNG）', '.png');
    if (!target) return;
    const picture = h('canvas', { width: width * sharp, height: (height + title) * sharp }), context = picture.getContext('2d');
    context.scale(sharp, sharp);
    context.fillStyle = '#fff';
    context.fillRect(0, 0, width, title);
    context.translate(0, title);
    this.#paint(context, width, height, null);
    context.translate(0, -title);
    context.fillStyle = COLORS.text;
    context.textAlign = 'left';
    context.textBaseline = 'middle';
    this.#cursor = null;
    context.fillText(this.#describe(), 8, title / 2 + 2);
    writeTarget(target, await new Promise((resolve) => { picture.toBlob(resolve); }));
  }
}
