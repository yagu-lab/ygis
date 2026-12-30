/** 標高の表の約束ごと（読み込み・計算・描画で共通） */
export const NODATA = -99999;        // 標高のないセルに入れる値
export const NODATA_LIMIT = -9000;   // これより小さい値は「標高なし」とみなす
export const NODE_CELLS = 64;        // 3D表示で一番細かい区画の1辺のセル数
