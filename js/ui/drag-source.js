/** ドラッグしてきたもの：ブラウザパネルの中のもの（背景図の接続先・ファイル）と、Finder やエクスプローラーのファイル。地図とレイヤパネルが受け取る */
const TYPE = 'application/x-ygis-source';
let current = null;

/** begin()：ドラッグし始めたときに呼ぶ → 落とされたときの処理 add(場所)。場所は { parent, index }（地図に落としたときは null） */
export function dragSource(node, begin) {
  node.draggable = true;
  node.addEventListener('dragstart', (ev) => {
    current = begin();
    ev.dataTransfer.setData(TYPE, '1');
    ev.dataTransfer.effectAllowed = 'copy';
  });
  node.addEventListener('dragend', () => { current = null; });
}

export const hasSource = (ev) => !!current && ev.dataTransfer.types.includes(TYPE);

/** Finder やエクスプローラーから、ファイルをドラッグしてきたか */
export const hasFiles = (ev) => !!ev.dataTransfer?.types.includes('Files');

/** ファイルを受け取れることを示す（カーソルに「＋」が付く） */
export function allowFiles(ev) {
  ev.preventDefault();
  ev.dataTransfer.dropEffect = 'copy';
}

export function takeSource(ev, place = null) {
  ev.preventDefault();
  current(place);
}
