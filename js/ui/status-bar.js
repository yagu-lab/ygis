/** ステータスバー：カーソル位置の座標・標高・傾斜、縮尺、座標系、2D/3D の状態、読み込みの進み具合。印刷レイアウトでは、操作の案内と用紙の名前だけ（ほかの欄は css/sheet.css で隠す） */
import { toLonLat } from '../core/crs.js';
import { num, scaleFrom } from '../core/format.js';
import { getSetting, setSetting } from '../core/settings.js';
import { $ } from './dom.js';

const HINTS = {
  '2d': '左ドラッグ：移動　ホイール：拡大・縮小',
  boxing: '右ドラッグ：移動　ホイール：拡大・縮小',
  '3d': '左ドラッグ：回転・傾き　右ドラッグ：移動　ホイール：拡大・縮小',
};

/** 座標の表し方。測量では X＝北、GIS では X＝東なので、方角を必ず添える */
const COORDINATES = {
  gis: { title: 'GIS式（X＝東・Y＝北）', blank: ['X（東） —', 'Y（北） —'], format: (e, n) => [`X（東） ${num(e, 2)}`, `Y（北） ${num(n, 2)}`] },
  survey: { title: '測量式（X＝北・Y＝東）', blank: ['X（北） —', 'Y（東） —'], format: (e, n) => [`X（北） ${num(n, 2)}`, `Y（東） ${num(e, 2)}`] },
  lonlat: { title: '緯度・経度', blank: ['北緯 —', '東経 —'], format: (e, n, epsg) => {
    const [lon, lat] = toLonLat(epsg, e, n);
    return [`北緯 ${lat.toFixed(7)}°`, `東経 ${lon.toFixed(7)}°`];
  } },
};

export function buildStatusBar(project, view) {
  let style = getSetting('coordinates', 'gis');
  if (!COORDINATES[style]) style = 'gis';
  let cursor = null;           // 地図の上のカーソル { px, py }
  let hint = '';               // いまの道具の案内
  let paper = null;            // 印刷レイアウトを開いている間の { hint, name }
  let boxing = false;          // 2D の左ドラッグを、地図の移動ではなく、範囲を囲むのに使う道具か

  const showCursor = () => {
    const point = cursor && project.epsg ? view.pick(cursor.px, cursor.py) : null;
    const [first, second] = point ? COORDINATES[style].format(point.e, point.n, project.epsg) : COORDINATES[style].blank;
    $('stFirst').textContent = first;
    $('stSecond').textContent = second;
    const { terrain } = project, value = point && terrain.valueAt(point.e, point.n), slope = point && terrain.slopeAt(point.e, point.n);
    $('stElevation').textContent = value === null ? '—' : `${num(value, 2)} m`;
    $('stSlope').textContent = slope === null ? '—' : `${num(slope, 1)}°`;
    const tree = point && project.treeAt(point.e, point.n);
    $('stTree').textContent = tree === null ? '—' : `${num(tree, 1)} m`;
  };

  const showGround = () => {
    for (const id of ['stElevationCell', 'stSlopeCell']) $(id).title = `DEM（${project.terrain.name}）の値`;
    $('stTreeCell').hidden = !project.woods.length;
    showCursor();
  };

  const showView = () => {
    if (document.activeElement !== $('stScale')) $('stScale').value = project.epsg ? `1:${num(view.scale)}` : '—';
    showCursor();
  };

  const showMode = () => {
    $('stHint').classList.toggle('is-tool', !paper && !!hint && !!project.layers.length);
    if (paper) {
      $('stMode').textContent = paper.name;
      $('stHint').textContent = paper.hint;
      return;
    }
    $('stMode').textContent = view.is3d ? `3D 立体　高さ×${num(view.exaggeration, 1)}` : '2D 平面図';
    $('stHint').textContent = !project.layers.length ? '' : hint + HINTS[boxing && !view.is3d ? 'boxing' : view.mode];
  };

  const showCrs = () => {
    const { crs } = project;
    $('stCrs').textContent = crs ? `EPSG:${crs.epsg}　${crs.short}` : '座標系 未設定';
    $('stCrs').title = crs ? `${crs.name}\n適用区域：${crs.area}` : '';
  };

  const showStyle = () => {
    $('stCoordinates').title = `${COORDINATES[style].title}\nクリックで切り替え（GIS式・測量式・緯度経度）`;
    showCursor();
  };
  const setStyle = (next) => {
    style = next;
    setSetting('coordinates', style);
    showStyle();
  };
  $('stCoordinates').onclick = () => {
    const styles = Object.keys(COORDINATES);
    setStyle(styles[(styles.indexOf(style) + 1) % styles.length]);
  };

  const scale = $('stScale');
  scale.onfocus = () => scale.select();
  scale.onkeydown = (ev) => {
    if (ev.key === 'Enter' && !ev.isComposing) {
      const value = scaleFrom(scale.value);
      if (value > 0 && project.epsg) view.setScale(value);
    } else if (ev.key !== 'Escape') return;
    scale.blur();
  };
  scale.onblur = showView;

  view.on('view', showView);
  view.on('mode', showMode);
  view.on('exaggeration', showMode);
  project.on('crs', () => { showCrs(); showView(); });
  project.on('layers', showMode);
  project.on('style', showCursor);
  project.on('ground', showGround);
  showCrs();
  showMode();
  showGround();
  showStyle();

  return {
    /** 座標の表し方の一覧 [{ title, chosen, choose() }]（「設定」メニュー用） */
    get coordinates() { return Object.entries(COORDINATES).map(([id, { title }]) => ({ title, chosen: id === style, choose: () => setStyle(id) })); },
    setCursor(point) {
      cursor = point;
      showCursor();
    },
    /** 道具の案内を出す。boxes：ドラッグで範囲を囲む道具か */
    setHint(text, boxes) {
      hint = text;
      boxing = boxes;
      showMode();
    },
    /** 印刷レイアウトを開いている間の案内 { hint, name（用紙の名前） }（null で、地図の案内に戻す） */
    setPaper(next) {
      paper = next;
      showMode();
    },
    /** 読み込みの進み具合（ratio 0〜1）。null で消す */
    setProgress(progress) {
      $('progress').hidden = !progress;
      $('stHint').hidden = !!progress;
      if (!progress) return;
      $('progressText').textContent = progress.text;
      $('progressBar').value = progress.ratio;
    },
  };
}
