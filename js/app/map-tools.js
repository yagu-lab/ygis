/** 地図の道具をそろえる：手のひら・選択・拡大と縮小・地物情報・計測・断面図の線・地点の集水域・GeoPDF の範囲と、編集の道具（地物を追加・頂点ツール・移動・回転・リング・分割） */
import { BasinTool } from '../tools/basin-tool.js';
import { RangeTool } from '../tools/range-tool.js';
import { RemoveRingTool } from '../tools/ring-tool.js';
import { IdentifyTool, PanTool, SelectTool, ZoomTool } from '../tools/select-tool.js';
import { SketchTool } from '../tools/sketch-tool.js';
import { Tools } from '../tools/tools.js';
import { MoveTool, RotateTool } from '../tools/transform-tool.js';
import { VertexTool } from '../tools/vertex-tool.js';

/**
 * parts = { project, view, selection, editor, results, digitizing（リング・分割。digitizing.js） }：どの道具にも、そのまま持たせるもの（道具の中の名前と重ならないよう、ふやさない）
 *  showProfile(線, 名前)：断面図を見せる、savePdf(範囲)：GeoPDF に保存する（→ 保存できたか）、forBasin：「地点の集水域」の道具だけに渡すもの（js/tools/basin-tool.js）
 *  → { tools（切り替え）, select, identify, measure, … }
 */
export function createMapTools(parts, { showProfile, savePdf, forBasin }) {
  const tools = new Tools(new PanTool(parts)), context = { ...parts, tools }, { project, editor, view, digitizing } = parts;
  const select = new SelectTool(context), identify = new IdentifyTool(context), zoomIn = new ZoomTool({ view }, false), zoomOut = new ZoomTool({ view }, true);
  const measure = new SketchTool(context, {
    title: '距離・面積を測る', geometry: 'line', choices: [['line', '線（距離）'], ['polygon', '面（面積）']], keep: true,
    extras: ({ geometry, points }) => (geometry === 'line' ? [{ label: '断面図を見る', disabled: points.length < 2, run: () => showProfile(points, '計測した線') }] : []),
  });
  const profile = new SketchTool(context, { title: '断面図の線を描く', geometry: 'line', onFinish: ([line]) => { tools.use(null); showProfile(line, '描いた線'); } });

  const basin = new BasinTool({ project, view, tools, ...forBasin });

  // GeoPDF の範囲：2D の地図があるときだけ使える
  const pdfRange = new RangeTool(context, savePdf), leavePdf = () => { if (tools.isUsing(pdfRange) && (view.is3d || !project.layers.length)) tools.use(null); };
  view.on('mode', leavePdf);
  project.on('layers', leavePdf);
  project.on('crs', () => pdfRange.clear());

  // 編集の道具
  const draw = new SketchTool(context, { title: '地物を追加', geometry: 'line', onFinish: (shape) => { editor.add(shape); } });
  const vertices = new VertexTool(context), move = new MoveTool(context), rotate = new RotateTool(context);
  const ring = new SketchTool(context, { title: 'リングを追加', geometry: 'polygon', guide: 'ポリゴンの内側に、くり抜く形を描きます。', targets: ([first]) => digitizing.polygonAt(first), onFinish: (shape) => digitizing.addRing(shape) });
  const fill = new SketchTool(context, { title: 'リングを充填', geometry: 'polygon', guide: 'ポリゴンの内側に、くり抜く形を描きます。そこが新しいポリゴンになります。', targets: ([first]) => digitizing.polygonAt(first), onFinish: (shape) => digitizing.fillRing(shape) });
  const unring = new RemoveRingTool(context);
  const split = new SketchTool(context, { title: '地物を分割', geometry: 'line', measures: false, guide: '横切る線を描きます。赤くなった地物が切れます。', targets: (points) => digitizing.cutBy(points), onFinish: (shape) => digitizing.split(shape) });
  const editing = { draw, vertices, move, rotate, ring, fill, unring, split };

  let layer = null;
  editor.on('change', () => {
    if (editor.layer === layer) return;
    layer = editor.layer;
    if (Object.values(editing).includes(tools.current)) tools.use(null);
    if (layer) draw.geometry = layer.geometry;
  });
  return { tools, select, identify, measure, profile, basin, zoomIn, zoomOut, pdfRange, ...editing };
}
