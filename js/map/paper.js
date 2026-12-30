/**
 * 紙に出す地図：2D の地図を、画面とは別の所に、紙の細かさ（DPI）で描く。GeoPDF（drawSheet）・印刷レイアウトの書き出し（drawMap）・その下絵（Proof）で、同じものを使う。
 *  見え方は、画面と同じにする：画面の 1px を 1/96 インチとみなして、線の太さ・点やラベルの大きさも、紙の上で同じ大きさになるように描く。
 *  選択の強調や描きかけの線など、レイヤではないものは描かない。
 *  大きな画像は1枚では作れないので、PIECE 角に分けて描く。となりとの継ぎ目が見えないよう、LAP ずつ重ねる。
 */
import * as THREE from '../../lib/three.min.js';
import { Problem } from '../core/problem.js';
import { h } from '../ui/dom.js';
import { CameraRig } from './camera-rig.js';
import { dressPen, writeText } from './labels.js';

export const DPI = 350;                // 印刷する紙の細かさ（1インチの点の数）
const INCH = 0.0254, SCREEN_DPI = 96;
const SHARP = Math.sqrt(DPI / SCREEN_DPI);        // 背景図のタイルを、どれだけ細かいものにするか（細かすぎると、地図の中の文字が小さくなりすぎる）。どの細かさで描いても、同じタイルを使う
const PIECE = 2048, LAP = 32;
const QUALITY = 0.92;                  // JPEG の画質
const WAIT_MS = 60;                    // 背景図のタイルが届いたかを、見に行く間隔
const CREDIT = { size: 9, color: '#222222' }, CREDIT_GAP = 5;      // 出典の文字と、紙の端からのすき間（画面の px）

const sleep = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

/**
 * 範囲 [西, 南, 東, 北] を、縮尺 1:scale で紙に出すときの大きさ → { extent, scale, width, height（点の数）, dot（1点の長さ m）, ratio（画面の 1px を、いくつの点で描くか）, paper: [横, 縦]（紙の大きさ m） }
 * extent は、点の数がちょうどになるように、右下を1点に満たない分だけ直した範囲
 */
export function sheetOf([west, south, east, north], scale, dpi = DPI) {
  const dot = scale * INCH / dpi, [width, height] = [east - west, north - south].map((length) => Math.max(1, Math.round(length / dot)));
  return { extent: [west, north - height * dot, west + width * dot, north], scale, width, height, dot, ratio: dpi / SCREEN_DPI, paper: [width / dpi * INCH, height / dpi * INCH] };
}

/** 区切りの始まる所の一覧（0 から length まで） */
function startsOf(length) {
  const starts = [0];
  while (starts.at(-1) + PIECE < length) starts.push(starts.at(-1) + PIECE - LAP);
  return starts;
}

/** 右下の隅に書く出典 → { size（文字の大きさ）, lines: [{ text, x, y }], box: [左, 上, 右, 下] }。width・height：紙の大きさ（画面の px） */
function placeCredits(pen, credits, width, height) {
  const texts = credits.map((credit) => `出典：${credit}`), widthOf = (text) => pen.measureText(text).width, right = width - CREDIT_GAP;
  dressPen(pen, CREDIT);
  const size = CREDIT.size * Math.min(1, (right - CREDIT_GAP) / Math.max(...texts.map(widthOf)));        // 紙の幅に入りきらないときは、文字を小さくする
  dressPen(pen, { ...CREDIT, size });
  const lines = texts.map((text, i) => ({ text, x: right - widthOf(text), y: height - CREDIT_GAP - size * (0.6 + 1.35 * (texts.length - 1 - i)) }));
  return { size, lines, box: [Math.min(...lines.map(({ x }) => x)), lines[0].y - size, right, height] };
}

/** 描画先：width×height 点の枠に、紙の一部を描いて、2D の canvas に移す */
class Frame {
  constructor(renderer, width, height) {
    Object.assign(this, { renderer, width, height, pixels: new Uint8Array(width * height * 4) });
    this.target = new THREE.WebGLRenderTarget(width, height, { samples: 4, stencilBuffer: true });
  }

  /** sheet の左上から [x, y] 点の所を、枠いっぱいに描く → 背景図のタイルの具合（MapView.paintOn） */
  paint(view, { extent: [west, , , north], dot, ratio }, [x, y]) {
    const { width, height } = this, rig = Object.assign(new CameraRig(), { origin: view.rig.origin, width: width / ratio, height: height / ratio });
    rig.distance = rig.distanceFor(dot * ratio);
    rig.target = { e: west + (x + width / 2) * dot, n: north - (y + height / 2) * dot, z: rig.origin.z };
    return view.paintOn(this.target, rig, ratio, SHARP);
  }

  /** 描いたものを読み出す。用意ができしだい、canvas に移せるようになる */
  async read() {
    await this.renderer.readRenderTargetPixelsAsync(this.target, 0, 0, this.width, this.height, this.pixels);
    if (!this.pixels[3]) throw new Problem('メモリが足りません。ほかのタブやソフトを閉じてから、もう一度お試しください。');       // 紙の白さえ描けていない
  }

  /** 左上の width×height 点を、canvas に移す（canvas の大きさも、それに合わせる） → その canvas に書くペン */
  copyTo(canvas, width, height) {
    const image = new ImageData(width, height), pen = canvas.getContext('2d', { willReadFrequently: true });
    for (let row = 0; row < height; row++) {                // 読み出した点は、下の行から並んでいる
      const from = (this.height - 1 - row) * this.width * 4;
      image.data.set(this.pixels.subarray(from, from + width * 4), row * width * 4);
    }
    if (canvas.width !== width || canvas.height !== height) Object.assign(canvas, { width, height });
    pen.setTransform(1, 0, 0, 1, 0, 0);
    pen.putImageData(image, 0, 0);
    return pen;
  }

  dispose() { this.target.dispose(); }
}

/** 紙の上の、ラベルの文字と場所。filled：ラベルを置かない所（出典など） */
function arrangeLabels(labels, { extent, width, height, dot, ratio }, filled = []) {
  const [west, , , north] = extent;
  return labels.arrange({ width: width / ratio, height: height / ratio, seen: extent, toScreen: ({ e, n }) => ({ px: (e - west) / dot / ratio, py: (north - n) / dot / ratio }), filled, whole: true });
}

/** sheet（sheetOf の結果）を、区切りごとに描いて、put(canvas, { x, y, width, height（紙の左上からの点） }, pen（画面の px で書けるペン）) に渡す → 取り寄せられなかった背景図があるか */
async function drawPieces({ view, labels }, sheet, texts, { onProgress, signal }, put) {
  const { width, height, ratio } = sheet, spots = startsOf(height).flatMap((y) => startsOf(width).map((x) => [x, y])), frame = new Frame(view.renderer, PIECE, PIECE), canvas = h('canvas');
  let missing = false;
  try {
    for (const [i, [x, y]] of spots.entries()) {
      onProgress(i / spots.length);
      let tiles = frame.paint(view, sheet, [x, y]);
      while (tiles.waiting) {
        await sleep(WAIT_MS);
        signal.throwIfAborted();
        tiles = frame.paint(view, sheet, [x, y]);
      }
      missing ||= tiles.failed > 0;
      await frame.read();
      const wide = Math.min(PIECE, width - x), tall = Math.min(PIECE, height - y), pen = frame.copyTo(canvas, wide, tall);
      pen.setTransform(ratio, 0, 0, ratio, -x, -y);
      const [left, top, right, bottom] = [x, y, x + wide, y + tall].map((dots) => dots / ratio);
      labels.write(pen, texts.filter(({ box }) => box[0] < right && box[2] > left && box[1] < bottom && box[3] > top));
      await put(canvas, { x, y, width: wide, height: tall }, pen);
      signal.throwIfAborted();
    }
  } finally {
    frame.dispose();
    view.requestRender();
  }
  return missing;
}

/** canvas → JPEG */
export async function jpegOf(canvas) {
  const blob = await new Promise((resolve) => { canvas.toBlob(resolve, 'image/jpeg', QUALITY); });
  if (!blob) throw new Problem('画像が大きすぎて作れません。範囲を小さくしてください。');
  return blob;
}

/**
 * GeoPDF 用：sheet を、右下に出典を書いて、区切りごとの画像にする → { pieces: [{ x, y, width, height, blob（JPEG） }], missing（取り寄せられなかった背景図があるか） }
 * map = { view, labels, project }、progress = { onProgress(文字, 割合), signal（中止） }
 */
export async function drawSheet(map, sheet, { onProgress, signal }) {
  const { credits: works } = map.project, { width, height, ratio } = sheet, pieces = [];
  const credits = works.length ? placeCredits(h('canvas').getContext('2d'), works, width / ratio, height / ratio) : null;
  const texts = arrangeLabels(map.labels, sheet, credits ? [credits.box] : []);
  const missing = await drawPieces(map, sheet, texts, { onProgress: (share) => onProgress('GeoPDF を作っています', share), signal }, async (canvas, spot, pen) => {
    if (credits) {
      dressPen(pen, { ...CREDIT, size: credits.size });
      credits.lines.forEach((line) => writeText(pen, line.text, line.x, line.y));
    }
    pieces.push({ ...spot, blob: await jpegOf(canvas) });
  });
  return { pieces, missing };
}

/** 印刷レイアウトの書き出し用：sheet を、1枚の canvas に描く → { canvas, missing } */
export async function drawMap(map, sheet, { onProgress, signal }) {
  const { width, height } = sheet, whole = h('canvas', { width, height }), pen = whole.getContext('2d');
  const missing = await drawPieces(map, sheet, arrangeLabels(map.labels, sheet), { onProgress: (share) => onProgress('地図を描いています', share), signal }, (canvas, { x, y }) => { pen.drawImage(canvas, x, y); });
  return { canvas: whole, missing };
}

/** 印刷レイアウトの画面に出す下絵：紙の地図を、画面の細かさで、すばやく描く。背景図は、届いているものだけで描く（届いたら、MapView が描き直しを知らせる） */
export class Proof {
  canvas = h('canvas');
  #frame = null;

  constructor(map) { this.map = map; }

  /** 描き終えたら canvas が新しくなる */
  async paint(sheet) {
    const { view, labels } = this.map, { width, height, ratio } = sheet;
    if (this.#frame?.width !== width || this.#frame.height !== height) {
      this.release();
      this.#frame = new Frame(view.renderer, width, height);
    }
    const frame = this.#frame, texts = arrangeLabels(labels, sheet);
    frame.paint(view, sheet, [0, 0]);
    await frame.read();
    const pen = frame.copyTo(this.canvas, width, height);
    pen.setTransform(ratio, 0, 0, ratio, 0, 0);
    labels.write(pen, texts);
  }

  /** 使わない間は、グラフィック機能のメモリを空ける */
  release() {
    this.#frame?.dispose();
    this.#frame = null;
  }
}
