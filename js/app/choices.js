/** いくつかの場所のメニューで共通に使う、選択肢の一覧（いま選ばれているものに ☑ が付く） */
import { RASTER_KINDS } from '../layers/dem-layer.js';
import { isDrawn } from '../layers/layer-node.js';
import { MODES } from '../ui/raster-form.js';

/** ラスタの「種類」の選択肢 */
export const kindItems = ({ project, loader }) => Object.entries(RASTER_KINDS).map(([kind, label]) => ({ label, checked: project.selected.kind === kind, run: () => loader.setKind(project.selected, kind) }));

/** ラスタの「表示」（塗り分け・陰影）の選択肢。森を立てている間は選べない */
export const modeItems = ({ project }) => MODES.map(([mode, label]) => ({ label, disabled: project.selected.style.stands, checked: project.selected.style.mode === mode, run: () => project.setStyle(project.selected, { mode }) }));

/** 不透明度の選択肢（細かくは「プロパティ」のスライダーで決める）。いくつも選んでいるときは、まとめて変える */
export const opacityItems = ({ project }) => {
  const layers = project.picked.filter(isDrawn);
  return [100, 80, 60, 40, 20].map((percent) => ({ label: `${percent}%`, checked: layers.every(({ opacity }) => Math.round(opacity * 100) === percent), stay: true, run: () => project.setDisplay(layers, { opacity: percent / 100 }) }));
};

/** 座標の表し方の選択肢 */
export const coordinateItems = ({ status }) => status.coordinates.map(({ title, chosen, choose }) => ({ label: title, checked: chosen, run: choose }));
