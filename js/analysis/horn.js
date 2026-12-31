/**
 * 3×3 セルの標高から、真ん中のセルの傾きを求める（Horn の方法。QGIS・GDAL の「傾斜」「陰影図」と同じ）。
 *  セルの並び：左上 a・上 b・右上 c／左 d・（真ん中）・右 f／左下 g・下 h・右下 m
 */

/** 一方の側の3つ（a・b・c）から、反対側の3つ（d・e・f）へ向かって、1 m 進むと何 m 上がるか。size：セルの大きさ m。東向き：rise(a, d, g, c, f, m, rx)、南向き：rise(a, b, c, g, h, m, ry) */
export const rise = (a, b, c, d, e, f, size) => (d + 2 * e + f - a - 2 * b - c) / (8 * size);

/** 東向き・南向きの傾き → 傾斜（度） */
export const degreesOf = (east, south) => Math.atan(Math.hypot(east, south)) * 180 / Math.PI;
