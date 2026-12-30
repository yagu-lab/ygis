/** 出来事（イベント）の通知。on() で登録し、emit() で知らせる。 */
export class Emitter {
  #handlers = new Map();

  /** 登録する。戻り値を呼ぶと登録を解除する */
  on(type, fn) {
    if (!this.#handlers.has(type)) this.#handlers.set(type, new Set());
    this.#handlers.get(type).add(fn);
    return () => this.#handlers.get(type).delete(fn);
  }

  emit(type, detail) {
    this.#handlers.get(type)?.forEach((fn) => fn(detail));
  }
}
