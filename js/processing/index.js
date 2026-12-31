/**
 * 解析・変換のツールの一覧。
 *  新しいツールは、js/processing/ に1つのファイルで書いて、下の TOOLS に並べる。それだけで、プロセッシングツールボックス・「ラスタ」「ベクタ」メニュー・キー操作・設定の小窓・進み具合の表示・
 *  「フォルダへ書き出してレイヤに加える」までが、そろって使えるようになる（オフライン用に、sw.js の FILES にも加えること）。
 *
 *  ツール = {
 *    id, menu（'raster' か 'vector'。「ラスタ」「ベクタ」のどちらのメニューに出すか。どちらにも出さなければ省く）, group（ツールボックスとメニューの分類）, isTop（メニューでは、分類の外の、一番上に出すか）, label, icon, hint, words（検索で見つけるための、ほかの呼び名）,
 *    obstacle(project) → いま使えない理由（使えるなら空）,
 *    given(project) → 設定の小窓に、はじめから入れておく値 { 欄の id: 値 },
 *    parameters = 設定の一覧（順に並ぶ。書き方は js/ui/tool-dialog.js）,
 *    note(値, project) → 設定の下に出す説明, check(値, project) → 使えない設定の理由（よければ空）,
 *    isExport（ファイルに書き出すだけで、レイヤには加えないか。関数 (値, project) でもよい）, single(値) → 1つのファイルだけを書き出すなら [種類の説明, 拡張子]（場所と名前を選んで保存する。省くか null なら、選んだフォルダに書き出す）,
 *    run(値, { onProgress(文字, 0〜1), signal, project }) → { sets: [{ files: { 拡張子: 中身 }, style（加えるレイヤの見た目）, kind（ラスタの種類。省くと、名前や値から見分ける）, name（ファイルの名前。省くと、「名前」の欄のもの）, suffix（名前の後ろに付ける文字）, expanded（凡例を開いて見せるか）, under（このレイヤのすぐ下に加える）, cut（io/dbf.js の writeDbf） }], summary（結果の説明）, warning（注意 [題, 文]） }。files と summary のほかは省ける
 *  }
 *  ここに置くのは、小窓で設定を決めて、データから新しい値や形を作るものだけ。表示や計測の道具（断面図・地物情報など）は「ビュー」、書き出しは「レイヤ」と右クリック、地図を見ながら進める解析（水流・集水域。hydrology.js を、専用のパネルから使う）はツールバーにある。
 */
import { buffer } from './buffer.js';
import { calculate } from './calculate.js';
import { clip } from './clip.js';
import { contour } from './contour.js';
import { flightKml } from './flight-kml.js';
import { joinPlace } from './join-place.js';
import { joinTable } from './join-table.js';
import { mask } from './mask.js';
import { mergeLayers } from './merge-layers.js';
import { intersect, union } from './overlap.js';
import { rasterMosaic } from './raster-mosaic.js';
import { hillshade, slope } from './relief.js';
import { terrainDsm } from './terrain-dsm.js';
import { warpRaster } from './warp-raster.js';
import { warpVector } from './warp-vector.js';

export const TOOLS = [calculate, contour, hillshade, slope, rasterMosaic, mask, warpRaster, terrainDsm, buffer, clip, intersect, union, warpVector, mergeLayers, joinTable, joinPlace, flightKml];

/** 分類ごとの一覧 [[分類, [ツール]]]。menu：省くと全部（ツールボックス用）、'raster'・'vector' なら、そのメニューに出すものだけ */
export const toolGroups = (menu = null) => [...Map.groupBy(TOOLS.filter((tool) => !menu || tool.menu === menu), ({ group }) => group)];
