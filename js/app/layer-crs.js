/** 地図の座標系と、レイヤの座標系（座標の数字はそのままで、読み方だけ）を変える */
import { getCrs, isPlane } from '../core/crs.js';
import { askCrs } from '../ui/dialogs.js';
import { notify } from '../ui/messages.js';

/** 地図の座標系を変えて、全体を表示する */
export function setMapCrs({ project, view }, epsg) {
  if (epsg === project.epsg) return;
  project.setCrs(epsg);
  project.emit('dirty');
  view.zoomToAll();
}

/** いま選び直せない理由（できるなら空） */
export function crsObstacle(layer, { project }) {
  if (layer.type === 'vector') return layer.data.dirty ? '保存していない編集があります。先に「レイヤ保存」をしてください。' : '';
  const others = project.layers.filter((l) => l.isRaster && l.data !== layer.data);
  return others.length ? 'ほかのラスタと座標系をそろえる必要があるため、変えられません。' : '';
}

/** 選んでもらって、変える → 変えたか */
export async function chooseLayerCrs(layer, { project, view }) {
  const isVector = layer.type === 'vector', obstacle = crsObstacle(layer, { project });
  if (obstacle) { notify('info', '座標系を選び直せません', obstacle); return false; }
  const epsg = await askCrs({ title: `座標系の設定：${layer.name}`, text: '座標の値は変えずに、読み方だけを変えます。', epsg: layer.epsg, geographic: isVector });
  if (!epsg) return false;
  if (isVector && getCrs(epsg).kind === 'geographic' && layer.sourceExtent?.some((value) => Math.abs(value) > 180)) {
    notify('warning', '緯度・経度ではないようです', '座標の値が大きすぎます。平面直角座標系を選んでください。');
    return false;
  }
  if (isVector) {
    layer.data.declareCrs(epsg);
    project.touch(layer.data);
  } else {
    project.layers.filter((l) => l.data === layer.data).forEach((twin) => { twin.epsg = epsg; });
    if (isPlane(epsg)) project.setCrs(epsg);
  }
  project.setStyle(layer, {});          // 表示とプロジェクトの「未保存」の印を、合わせる
  if (layer.extent) view.zoomTo(layer.extent);
  return true;
}
