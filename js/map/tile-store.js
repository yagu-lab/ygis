/**
 * タイル画像の取り寄せと保管。
 *  画面に必要なものから順に取り寄せる。一度見たタイルは端末に保存し、電波のない所でも表示できるようにする。
 */
import * as THREE from '../../lib/three.min.js';

const PARALLEL = 10;                      // 同時に取り寄せる数
const KEEP_TEXTURES = 360;                // 画面用に持っておく枚数
const CACHE = 'ygis-tiles';               // 端末に保存する場所の名前（sw.js の掃除の対象から外してある）
const CACHE_LIMIT = 6000, CACHE_TRIM = 1000;
const FRESH_MS = 30 * 24 * 3600 * 1000;   // 保存したものを、取り直さずに使う期間
const RETRY_MS = 20000;
const SAVED_AT = 'x-ygis-saved';

export class TileStore {
  #entries = new Map();                   // URL → { state, texture, wanted（最後に必要とした回）, priority, retryAt }
  #loading = 0;
  #turn = 0;
  #saves = 0;

  /** onLoad：画像が届いたときに呼ぶ */
  constructor(onLoad) {
    this.onLoad = onLoad;
  }

  /** 画面を描く前に呼ぶ */
  begin() { this.#turn++; }

  /** このタイルが必要だと伝える → { state: 'ready' 'empty'（配信元にない）'loading' 'failed', texture } */
  want(url, priority) {
    let entry = this.#entries.get(url);
    if (!entry) this.#entries.set(url, entry = { state: 'waiting', texture: null });
    if (entry.state === 'failed' && performance.now() > entry.retryAt) entry.state = 'waiting';
    entry.wanted = this.#turn;
    entry.priority = priority;
    return entry;
  }

  /** すでに届いているものだけを調べる（なければ null） */
  peek(url) {
    const entry = this.#entries.get(url);
    if (entry?.state !== 'ready') return null;
    entry.wanted = this.#turn;
    return entry.texture;
  }

  /** 画面を描いたあとに呼ぶ：必要なものを取り寄せ始め、使わなくなった画像を捨てる */
  end() {
    this.#startNext();
    const ready = [...this.#entries].filter(([, e]) => e.texture);
    if (ready.length <= KEEP_TEXTURES) return;
    ready.sort((a, b) => a[1].wanted - b[1].wanted).slice(0, ready.length - KEEP_TEXTURES).forEach(([url, entry]) => {
      if (entry.wanted === this.#turn) return;
      entry.texture.dispose();
      this.#entries.delete(url);
    });
  }

  #startNext() {
    if (this.#loading >= PARALLEL) return;
    [...this.#entries].filter(([, e]) => e.state === 'waiting' && e.wanted === this.#turn)
      .sort((a, b) => a[1].priority - b[1].priority).slice(0, PARALLEL - this.#loading)
      .forEach(([url, entry]) => this.#load(url, entry));
  }

  async #load(url, entry) {
    this.#loading++;
    entry.state = 'loading';
    try {
      const blob = await this.#fetch(url);
      if (blob) {
        const texture = new THREE.Texture(await createImageBitmap(blob, { premultiplyAlpha: 'none' }));
        texture.flipY = false;
        texture.minFilter = THREE.LinearMipmapLinearFilter;
        texture.anisotropy = 8;
        texture.needsUpdate = true;
        entry.texture = texture;
      }
      entry.state = blob ? 'ready' : 'empty';
    } catch {
      entry.state = 'failed';
      entry.retryAt = performance.now() + RETRY_MS;
    }
    this.#loading--;
    this.onLoad();
    this.#startNext();
  }

  /** 端末に保存したもの、なければ配信元から取り寄せる（配信元にないときは null） */
  async #fetch(url) {
    const cache = await self.caches?.open(CACHE).catch(() => null);
    const saved = await cache?.match(url);
    if (saved && Date.now() - Number(saved.headers.get(SAVED_AT)) < FRESH_MS) return saved.blob();
    let response;
    try {
      response = await fetch(url, { credentials: 'omit' });
    } catch (error) {
      if (saved) return saved.blob();     // 電波がないときは、古くても保存したものを使う
      throw error;
    }
    if (response.status === 404 || response.status === 204) return null;
    if (!response.ok) throw new Error(String(response.status));
    const blob = await response.blob();
    if (cache) {
      cache.put(url, new Response(blob, { headers: { [SAVED_AT]: String(Date.now()) } })).catch(() => {});   // 空き容量がなければ保存しない
      if (this.#saves++ % 200 === 0) trim(cache);      // はじめの1枚でも見る（少しずつ使う人でも、たまり続けないように）
    }
    return blob;
  }
}

/** 保存した枚数が上限を超えたら、古いものから消す（空き容量は、同じ公開先のほかのアプリと分け合っているため、使いすぎない） */
async function trim(cache) {
  const keys = await cache.keys();
  if (keys.length > CACHE_LIMIT) await Promise.all(keys.slice(0, keys.length - CACHE_LIMIT + CACHE_TRIM).map((key) => cache.delete(key)));
}
