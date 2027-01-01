/**
 * プロジェクトファイル（.ygis）：中身は文字（JSON）。データ本体は入れず、元ファイルの名前と参照の番号、レイヤの設定、視点を記録する。
 *  layers はレイヤとグループの木（グループは children に中身を持つ）。形式1（Ver.0.2 系）は、グループのない同じ形。
 *  data（番号）：同じ番号のレイヤは、データを共有している（複製したレイヤ）。uid：印刷レイアウトの凡例（layouts の中）が、レイヤを指すための名札。layouts：印刷レイアウトの一覧（Ver.0.41 までは、layout に1つだけ）。
 *  前の版の記録は、modernize（Ver.0.32 まで：標高ベースと樹冠を、id で選んでいた）・restyle（Ver.0.33 まで：階級区分がなく、「森」の塗り方があった）・repaint（Ver.0.34 まで：線と塗りが、同じ1つの色だった）・arrange（Ver.0.35 まで：カテゴリの並びは、いつも値の順だった）・outline（Ver.0.39.2 まで：ラベルの縁取りは、選べなかった）で、今の形にそろえる。
 */
import { placeOfBoundary } from '../analysis/forest.js';
import { isPlane } from '../core/crs.js';
import { clamp } from '../core/format.js';
import { Problem } from '../core/problem.js';
import { sampleOf } from '../core/samples.js';
import { inNaturalOrder, isCategories } from '../layers/categories.js';
import { RASTER_KINDS } from '../layers/dem-layer.js';
import { FlowLayer, usableRange } from '../layers/flow-layer.js';
import { Group } from '../layers/layer-node.js';
import { MissingLayer } from '../layers/missing-layer.js';
import { TileLayer } from '../layers/tile-layer.js';
import { keepHandle } from './handle-store.js';
import { usableStyle } from './style-file.js';

const FORMAT = 2;                // 書き方を変えて、前の版で読めなくなるときに上げる
const SIMPLE = 0.33;             // この版から、地面と森は、ラスタの種類と「森の立体化」だけで決まる
const CLASSED = 0.34;            // この版から、階級区分がある。森らしい塗り方は「森の立体化」だけになった
const PARTED = 0.35;             // この版から、点・線・面の「線」と「塗り」の色が分かれている。「天然林の範囲」のつまみの目盛りも変わった
const ARRANGED = 0.36;           // この版から、カテゴリの色の一覧の並びが、凡例の並びになった
const POINT_EDGE = 0.16;          // 前の版の、点の白い縁の太さ（大きさに対する割合）

/** 1つ分の記録。numberOf(データ)：データの通し番号 */
function describe(node, numberOf) {
  const { type, uid, name, visible, opacity, expanded, credit } = node;
  if (type === 'missing') return { ...node.saved, uid, name, visible, opacity };
  if (type === 'group') return { type, name, visible, expanded, children: node.children.map((child) => describe(child, numberOf)) };
  const common = { type, uid, name, visible, opacity, expanded, credit };
  if (type === 'tile') return { ...common, url: node.url, min: node.min, max: node.max };
  if (type === 'flow') return { ...common, grounds: node.grounds, ...(node.within && { within: node.within }), style: { ...node.style } };
  const { files, ...rest } = node.source;
  for (const file of files) {
    if (!file.handle) continue;
    file.ref ??= crypto.randomUUID();
    keepHandle(file.ref, file.handle);
  }
  return {
    ...common, epsg: node.epsg, ...(type === 'vector' && { geometry: node.geometry, crsAssumed: node.data.crsAssumed }), ...(type === 'dem' && { kind: node.kind }),
    data: numberOf(node.data), ...(node.style && { style: { ...node.style } }),
    source: { ...rest, files: files.map(({ handle, ...file }) => file) },
  };
}

/** プロジェクトの内容 → .ygis の文字。settings：余裕率など、計測の設定、layouts：印刷レイアウトの一覧（使っていなければ undefined） */
export function encodeProject(project, view, settings, layouts) {
  const known = [], numberOf = (data) => (known.includes(data) ? known.indexOf(data) : known.push(data) - 1);
  return JSON.stringify({
    app: 'YGIS', format: FORMAT, version: self.YGIS_VERSION, savedAt: new Date().toISOString(),
    epsg: project.epsg, view: view.getState(), settings, layers: project.root.children.map((node) => describe(node, numberOf)), layouts,
  }, null, 2);
}

/** .ygis の文字 → 記録の内容 */
export function decodeProject(text) {
  let data = null;
  try { data = JSON.parse(text); } catch { /* 下でまとめて知らせる */ }
  if (data?.app !== 'YGIS' || !Array.isArray(data.layers)) throw new Problem('YGIS のプロジェクトファイルとして読み取れません。');
  if (data.format > FORMAT) throw new Problem(`新しい版の YGIS（Ver.${data.version}）で保存されたファイルです。ページを再読み込みしてください。`);
  tidy(data);
  if (!isPlane(data.epsg)) {
    if (data.layers.some(isPlaced)) throw new Problem('座標系の記録を読み取れませんでした。');
    data.epsg = null;
  }
  const version = parseFloat(data.version);
  if (version < SIMPLE) modernize(data);
  if (version < CLASSED) restyle(data.layers);
  if (version < PARTED) repaint(data.layers);
  if (version < ARRANGED) arrange(data.layers);
  outline(data.layers);
  if (!Array.isArray(data.layouts)) data.layouts = data.layout ? [data.layout] : [];
  return data;
}

const isObject = (value) => typeof value === 'object' && !!value;
const isView = (view) => [view?.target?.e, view?.target?.n, view?.metersPerPixel, ...(view?.mode === '3d' ? [view.pitch, view.azimuth] : [])].every(Number.isFinite) && view.metersPerPixel > 0;
/** レイヤかグループとして、読み取れる記録か */
const isNode = (node) => isObject(node) && (node.type === 'group' || (node.type === 'tile' ? typeof node.url === 'string' : node.type === 'flow' ? !!node.grounds?.length && node.grounds.every?.((uid) => typeof uid === 'string') : ['dem', 'photo', 'vector', 'table'].includes(node.type) && !!node.source?.files?.length && node.source.files.every?.((file) => typeof file?.name === 'string')));
/** 座標のあるもの（表のほか）か、それを含むグループか */
const isPlaced = ({ type, children }) => (type === 'group' ? children.some(isPlaced) : type !== 'table');

/** 壊れた記録（途中で切れた、手で書きかえた など）でも、読み取れるところだけで開けるようにする。data.lost：除いたレイヤの数 */
function tidy(data) {
  data.lost = 0;
  const usable = (nodes) => (Array.isArray(nodes) ? nodes : []).filter((node) => {
    if (!isNode(node)) data.lost++;
    else if (node.type === 'group') node.children = usable(node.children);
    return isNode(node);
  });
  data.layers = usable(data.layers);
  if (!isObject(data.settings)) data.settings = {};
  if (!isView(data.view)) data.view = null;
}

/**
 * Ver.0.32 までの記録を、今の形にそろえる。当時は、地面（標高ベース）と立てる森（樹冠）を、ツールバーで選んでいた。
 *  地面に選んでいた DSM は、種類を DEM にする。立てていた森は「森の立体化」を ON にする。
 *  data.newGround：前は使っていなかったのに、これからは地面になる DEM の名前（計測の値が変わることを、知らせるため）
 */
function modernize(data) {
  const isOld = !Array.isArray(data.base), rasters = [], ids = new Map();      // isOld：Ver.0.31 まで（表示中のものから、自動で選んでいた）
  const visit = (nodes, shown) => nodes.forEach((node) => {
    const visible = shown && !!node.visible;
    if (node.type === 'group') { visit(node.children, visible); return; }
    if (isOld) node.expanded = false;                                          // レイヤは、たたんだ1行で始める
    if (node.type !== 'dem') return;
    const id = node.id ?? ids.get(node.data) ?? node;                          // 複製したレイヤは、同じ番号のデータを持つ
    ids.set(node.data ?? node, id);
    rasters.push({ node, id, kind: node.kind ?? 'dem', visible });
    if (node.style?.multiply) node.opacity = Math.min(+node.opacity, 0.5);     // なくなった「乗算」は、半透明で代える
  });
  visit(data.layers, true);
  const pick = (test) => rasters.filter(test).map(({ id }) => id), choices = [({ kind, visible }) => kind === 'dem' && visible, ({ kind }) => kind === 'dem', ({ kind }) => kind === 'dsm'];
  const base = !isOld ? data.base : rasters.some(({ id }) => id === data.base) ? [data.base] : choices.map(pick).find((found) => found.length) ?? [];
  const trees = isOld ? pick(({ id, kind, visible }) => kind !== 'dem' && visible && !base.includes(id)) : data.trees ?? [];
  for (const { node, id, kind } of rasters) {
    if (kind === 'dsm' && base.includes(id)) node.kind = 'dem';
    if (kind === 'dcm') node.style = { ...node.style, stands: trees.includes(id) };
  }
  data.newGround = rasters.filter(({ id, kind }) => kind === 'dem' && !base.includes(id)).map(({ node }) => String(node.name));
}

/**
 * Ver.0.33 までのラスタの見た目を、今の形にそろえる。
 *  「森」か、天然林・人工林の色で見ていた DCM は、今の初めの見た目（樹高の階級区分）にする。ほかは、選んであった色を、連続の色分けとして引き継ぐ。
 */
function restyle(nodes) {
  for (const node of nodes) {
    if (node.type === 'group') restyle(node.children);
    if (node.type !== 'dem') continue;
    const { mode, ramp, reversed, min, max, least, ...style } = node.style ?? {}, wasForest = mode === 'forest';
    node.style = { ...style, ...(node.kind === 'dcm' && (wasForest || ramp === 'species') ? {} : { mode: wasForest ? 'relief' : mode, ramp, reversed, min, max, classed: false }), ...(least !== 1 && { least }) };      // 1 m は、前の版の初めの値
    const sample = sampleOf(node.source?.url);
    if (sample && /^サンプル/.test(node.name)) node.name = sample.name;
  }
}

/**
 * Ver.0.34 までの見た目を、今の形にそろえる。
 *  点・線・面：1つだった色を、線（面の輪郭）と塗りの両方に使う。点は、その色の丸に、大きさに見合った白い縁。
 *  DCM：「天然林の範囲」のつまみを、同じ見分け方になる位置へ移す。動かしていなかったもの（0.5）は、今の初めの位置（真ん中）にする。
 */
function repaint(nodes) {
  for (const node of nodes) {
    const { style } = node;
    if (node.type === 'group') repaint(node.children);
    if (!style) continue;
    if (node.type === 'dem' && typeof style.balance === 'number' && style.balance !== 0.5) style.balance = placeOfBoundary(style.balance);
    if (node.type !== 'vector') continue;
    style.fillColor = style.color;
    if (node.geometry === 'point') Object.assign(style, { color: '#ffffff', width: Math.round(style.size * POINT_EDGE * 2) / 2 || 1.5, fill: true, fillOpacity: 1 });
  }
}

/** Ver.0.35 までの、点・線・面のカテゴリの色の一覧を、値の順（当時の凡例の並び）にそろえる */
function arrange(nodes) {
  for (const { type, children, style } of nodes) {
    if (type === 'group') arrange(children);
    if (type === 'vector' && isCategories(style?.categories)) style.categories = inNaturalOrder(style.categories);
  }
}

/** ラベルの縁取りの記録がない、前の版の点・線・面では、当時と同じ太さ（文字が大きいほど太い）にする */
function outline(nodes) {
  for (const { type, children, style } of nodes) {
    if (type === 'group') outline(children);
    if (type === 'vector' && style?.labelSize && !('labelHalo' in style)) style.labelHaloWidth = clamp(Math.round(style.labelSize / 4) / 2, 1.5, 5);
  }
}

/** 記録 → レイヤかグループ。ファイルを使うものは、読み込むまでの仮のレイヤ（MissingLayer）にする */
export function restoreNode(saved) {
  if (saved.type === 'group') return Object.assign(new Group(String(saved.name), saved.children.map(restoreNode)), { visible: !!saved.visible, expanded: !!saved.expanded });
  if (saved.type === 'flow') return applySaved(new FlowLayer({ ...saved, within: usableRange(saved.within) }), saved);
  return saved.type === 'tile' ? applySaved(new TileLayer(saved), saved) : new MissingLayer(saved, 'まだ読み込んでいません');
}

/** 記録しておいた名前・表示・見た目を、読み込んだレイヤに戻す */
export function applySaved(layer, saved) {
  if (layer.type === 'dem') layer.setKind(saved.kind in RASTER_KINDS ? saved.kind : 'dem');
  else if (layer.type === 'vector') layer.data.crsAssumed = !!saved.crsAssumed;
  Object.assign(layer, {
    uid: saved.uid ?? layer.uid, name: String(saved.name), visible: !!saved.visible, opacity: clamp(+saved.opacity, 0, 1), expanded: !!saved.expanded, credit: layer.credit || String(saved.credit ?? ''),
  });
  if (layer.style) Object.assign(layer.style, usableStyle(layer, saved.style).style);
  return layer;
}
