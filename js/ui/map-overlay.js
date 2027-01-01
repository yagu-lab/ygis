/** 地図の上に重ねる表示：縮尺バー、方位記号、3D の高さの強調、出典、最初の案内 */
import { num } from '../core/format.js';
import { EXAGGERATIONS } from '../map/map-view.js';
import { segmented } from './dialog.js';
import { $, h } from './dom.js';
import { icon } from './icons.js';

const BAR_PX = 140;          // 縮尺バーの長さの上限
const GSI_PAGE = 'https://maps.gsi.go.jp/development/ichiran.html';      // 地理院タイルの出典の表示で求められているリンク先

export function buildMapOverlay(project, view) {
  const heights = segmented('3D の高さの強調', EXAGGERATIONS.map((value) => [value, `${num(value, 1)}倍`]), (value) => view.setExaggeration(value));
  $('relief').append(heights.node);
  $('compass').onclick = () => { if (view.is3d) view.faceNorth(); };

  let isWelcome = true;                // サンプルデータの案内を出すか（× を押したら、アプリを開き直すまで出さない）
  $('welcomeClose').append(icon('close'));
  $('welcomeClose').onclick = () => { isWelcome = false; showState(); };

  const showExaggeration = () => heights.sync(view.exaggeration);

  const showView = () => {
    $('compassNeedle').style.transform = `rotate(${-view.rig.azimuth}rad)`;
    if (view.is3d) return;
    // 1・2・5 の付く切りのよい長さで、上限に収まる一番長いもの
    const mpp = view.rig.metersPerPixel, limit = BAR_PX * mpp, unit = 10 ** Math.floor(Math.log10(limit));
    const length = [5, 2, 1].map((k) => k * unit).find((v) => v <= limit);
    $('scaleBarLine').style.width = `${length / mpp}px`;
    $('scaleBarText').textContent = length >= 1000 ? `${length / 1000} km` : length >= 1 ? `${length} m` : `${+(length * 100).toPrecision(1)} cm`;
  };

  const showState = () => {
    const empty = !project.epsg;                      // 地図に出すものがない（座標のない表だけのときも）
    $('welcome').hidden = project.layers.length > 0 || !isWelcome;
    $('compass').hidden = empty;
    $('scaleBar').hidden = empty || view.is3d;
    $('relief').hidden = empty || !view.is3d;
    $('compass').title = view.is3d ? '方位（クリックで北を上に戻す）' : '方位（2D は常に北が上）';
    const { credits } = project;
    $('credit').replaceChildren(...(credits.length ? [h('span', {}, '出典：'), h('ul', {}, credits.map((credit) => h('li', {},
      credit.includes('地理院タイル') ? h('a', { href: GSI_PAGE, target: '_blank', rel: 'noopener' }, credit) : credit)))] : []));
  };

  view.on('view', showView);
  view.on('mode', showState);
  view.on('exaggeration', showExaggeration);
  project.on('layers', showState);
  project.on('crs', showState);
  project.on('style', showState);
  showExaggeration();
  showState();
}
