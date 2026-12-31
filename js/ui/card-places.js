/**
 * 地図の上の小窓（谷線・道具）の置き場所。
 *  開くと、地図の右上から、重ならないように並べる：下に入れば下、入らなければ左。入る所のない狭い画面では、縦に並べて高さを分け合い、中をスクロールできるようにする。
 *  題をつかむと、好きな所へ動かせる。動かした小窓は、地図が狭くなっても、はみ出さない所に寄せる。題のダブルクリックか、開き直すと、右上の並びに戻る。
 */
import { clamp } from '../core/format.js';
import { hold, isGrab } from './hold.js';

const EDGE = 10, GAP = 8;                // 地図の端と、小窓どうしの間に空ける幅 px
const ROOM = 330;                        // 並べる所を決めるときに見込む高さ px（使っている間に中身が増えて、急に別の所へ移らないように）

const meets = (a, b) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

/** cards：小窓（並べる順。1つ目の子が、題）、corner：右上にある方位記号など（小窓は、その下から並べる） → 並べ直す関数（小窓を開け閉めしたとき・中身が変わったときに呼ぶ） */
export function placeCards(map, corner, cards) {
  const spots = new Map();               // 動かした小窓（と、そのとき開いていた小窓） → 置く所 { x, y, most（高さの上限。なければ、地図の高さまで） }
  const put = (card, { x, y }, most) => Object.assign(card.style, { left: `${x}px`, top: `${y}px`, maxHeight: `${most}px` });
  const sizeOf = (card) => ({ w: card.offsetWidth, h: card.scrollHeight });      // scrollHeight：高さを抑えていても、中身の全部の高さ

  const arrange = () => {
    const shown = cards.filter((card) => !card.hidden), { clientWidth: width, clientHeight: height } = map, top = corner.offsetHeight ? corner.offsetTop + corner.offsetHeight + GAP : EDGE, floor = height - EDGE, boxes = [];
    for (const card of cards) if (card.hidden) spots.delete(card);
    const free = shown.filter((card) => !spots.has(card)), beside = ({ w }) => corner.offsetLeft - GAP - w;       // beside：方位記号の左に置くときの x
    for (const card of shown.filter((each) => spots.has(each))) {
      const { x, y, most = height } = spots.get(card), size = sizeOf(card), w = size.w, h = Math.min(size.h, most), box = { x: clamp(x, 0, Math.max(0, width - w)), y: clamp(y, 0, Math.max(0, height - h)), w, h };
      put(card, box, Math.min(most, height));
      boxes.push(box);
    }
    const isCrowded = !free.every((card) => {
      const { w, h } = sizeOf(card), tall = boxes.length && !spots.size ? Math.max(h, ROOM) : h, places = [{ x: width - EDGE - w, y: top }, ...boxes.flatMap((box) => [{ x: box.x + box.w - w, y: box.y + box.h + GAP }, { x: box.x - GAP - w, y: box.y }]), { x: beside({ w }), y: EDGE }];
      const place = places.find(({ x, y }) => x >= 0 && y + tall <= floor && !boxes.some((box) => meets({ x, y, w, h: tall }, box)));
      if (!place) return false;
      put(card, place, floor - place.y);
      boxes.push({ ...place, w, h });
      return true;
    });
    if (!isCrowded) return;
    const share = (floor - EDGE - GAP * (free.length - 1)) / free.length;
    free.reduce((y, card, i) => {
      const size = sizeOf(card), rest = free.slice(i + 1).reduce((sum, each) => sum + Math.min(sizeOf(each).h, share) + GAP, 0), most = floor - y - rest, x = beside(size);
      put(card, { x: x >= 0 ? x : width - EDGE - size.w, y }, most);
      return y + Math.min(size.h, most) + GAP;
    }, EDGE);
  };

  for (const card of cards) {
    const isOnBar = ({ target }) => !target.closest('button');
    card.firstElementChild.addEventListener('pointerdown', (start) => {
      if (!isGrab(start) || !isOnBar(start)) return;
      const { offsetLeft: x, offsetTop: y } = card;
      hold(start, {
        slack: 3,
        begin: () => {
          map.append(card);                                                  // 手前に出す
          for (const each of cards) if (!each.hidden && !spots.has(each)) spots.set(each, { x: each.offsetLeft, y: each.offsetTop, most: parseFloat(each.style.maxHeight) });      // ほかの小窓は、動かさない
        },
        move: (ev) => { spots.set(card, { x: x + ev.clientX - start.clientX, y: y + ev.clientY - start.clientY }); arrange(); },
        done: () => spots.set(card, { x: card.offsetLeft, y: card.offsetTop }),
      });
    });
    card.firstElementChild.addEventListener('dblclick', (ev) => { if (isOnBar(ev)) { spots.delete(card); arrange(); } });
  }
  const watch = new ResizeObserver(arrange);
  watch.observe(map);
  watch.observe(corner);
  return arrange;
}
