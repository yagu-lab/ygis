/** XYZ タイルの接続先の一覧（ブラウザパネルに並ぶもの）。ブラウザに覚えておく */
import { Emitter } from './emitter.js';
import { getSetting, setSetting } from './settings.js';

const KEY = 'tileConnections';
const gsi = (name, path, title) => ({ name, url: `https://cyberjapandata.gsi.go.jp/xyz/${path}`, min: 2, max: 18, credit: `国土地理院（地理院タイル「${title}」）` });
const PRESETS = [
  gsi('地理院タイル（標準地図）', 'std/{z}/{x}/{y}.png', '標準地図'),
  gsi('地理院タイル（淡色地図）', 'pale/{z}/{x}/{y}.png', '淡色地図'),
  gsi('地理院タイル（全国最新写真）', 'seamlessphoto/{z}/{x}/{y}.jpg', '全国最新写真（シームレス）'),
];

export class Connections extends Emitter {
  list = getSetting(KEY, PRESETS);

  #commit() {
    setSetting(KEY, this.list);
    this.emit('change');
  }

  /** before を after に書き換える。before が null なら新しく加える */
  put(before, after) {
    const at = this.list.indexOf(before);
    if (at < 0) this.list.push(after); else this.list[at] = after;
    this.#commit();
  }

  remove(connection) {
    this.list = this.list.filter((c) => c !== connection);
    this.#commit();
  }

  /** 消してしまった初期の接続先を戻す（自分で加えたものは残す） */
  restorePresets() {
    this.list = [...PRESETS, ...this.list.filter((c) => !PRESETS.some((p) => p.url === c.url))];
    this.#commit();
  }
}
