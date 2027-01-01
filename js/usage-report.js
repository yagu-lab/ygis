/**
 * 利用状況の集計：起動の合図（ygis:usage。js/core/usage.js）を受け取り、1回の起動を1件として、記録先（YAGU-LAB の Google スプレッドシート）へ送る。
 *  開いたファイル・座標・操作の内容は扱わない。送る項目と決まりは アプリ変更メモ.md の 6。項目を増やすときは、先にユーザーの了承を得る。
 *  合図に間に合うように、index.html で js/boot.js より先に読み込む。ここで失敗しても、アプリの動きには影響させない（すべて try の中で行う。エラーが外に出ると、js/boot.js が起動の失敗とみなすため）。
 *  つながっていないときは、このブラウザの中にためて、次につながったときに送る。ENDPOINT が空の間は、何もしない。
 */
(() => {
  const ENDPOINT = 'https://script.google.com/macros/s/AKfycbwc-fuqh5O8hSSb6Vx9MRaPNdwySClGWNdV60cO5OTLn2DOHZnt71UanXbK4XEKhI43NQ/exec';      // 記録係（Google Apps Script）のウェブアプリの URL
  const TOKEN = 'deedd8cc87ea2901cf54';                 // 記録用の合言葉。公開されるもので、秘密ではない（記録を読むには、別の合言葉が要る）
  const QUEUE = 'ygis.stats.queue', DEVICE = 'ygis.stats.id', OFF = 'ygis.stats.off';      // 保存する名前
  const MAX_KEPT = 300, MAX_SENT = 50;                  // ためておく件数・一度に送る件数の上限
  const IS_LOCAL = !/^https?:$/.test(location.protocol) || /^(localhost|127\.|\[::1\])/.test(location.hostname);      // 手元で確かめているときは、数えない
  if (!ENDPOINT || IS_LOCAL) return;

  const command = new URLSearchParams(location.search).get('stats');      // ?stats=me：この端末を数えない（開発者用）、?stats=on：元に戻す
  const isReload = performance.getEntriesByType('navigation')[0]?.type === 'reload' && history.state !== 'mended';      // 再読み込みは、起動に数えない。js/boot.js が、起動をやり直したときは数える
  let isSending = false;

  const load = () => {
    try {
      const kept = JSON.parse(localStorage.getItem(QUEUE));
      return Array.isArray(kept) ? kept : [];
    } catch {
      return [];
    }
  };
  const keep = (records) => localStorage.setItem(QUEUE, JSON.stringify(records.slice(-MAX_KEPT)));
  const newId = () => crypto.randomUUID?.() ?? `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;

  /** 端末ごとの番号（でたらめに決めた文字。このブラウザの中にだけ保存する） */
  const deviceId = () => {
    const id = localStorage.getItem(DEVICE) ?? newId();
    localStorage.setItem(DEVICE, id);
    return id;
  };

  const systemName = () => {
    const { userAgent, maxTouchPoints, webdriver } = navigator;
    if (webdriver || /bot|crawl|spider|headless|lighthouse|preview/i.test(userAgent)) return 'bot';
    if (/Macintosh/.test(userAgent) && maxTouchPoints > 1) return 'iPad';
    const [, name] = [[/iPhone|iPod/, 'iPhone'], [/iPad/, 'iPad'], [/Android/, 'Android'], [/Windows/, 'Windows'], [/Macintosh/, 'Mac'], [/CrOS/, 'ChromeOS'], [/Linux|X11/, 'Linux']]
      .find(([pattern]) => pattern.test(userAgent)) ?? [];
    return name ?? 'other';
  };

  /** どこのリンクから来たか（? より後ろは除く） */
  const referrer = () => {
    if (!document.referrer) return '';
    const { origin, pathname } = new URL(document.referrer);
    return origin + pathname;
  };

  /** 1件をためる。項目の名前は、記録係のコード（PWAビューア）とそろえる */
  const add = (kind, version) => {
    const system = systemName();
    keep([...load(), {
      e: newId(), t: Date.now(), a: 'ygis', v: kind, d: deviceId(), o: system, w: version,
      s: matchMedia('(display-mode: standalone)').matches || navigator.standalone === true ? 1 : 0, n: navigator.onLine ? 1 : 0, i: isReload ? 1 : 0,
      r: referrer(), p: location.origin + location.pathname, u: system === 'other' ? navigator.userAgent.slice(0, 300) : '',
    }]);
  };

  /** ためたものを送る。届いたら消し、残りがあれば続ける。失敗したら、次の機会まで残す */
  const send = async () => {
    try {
      if (isSending || !navigator.onLine) return;
      isSending = true;
      for (let records = load().slice(0, MAX_SENT); records.length; records = load().slice(0, MAX_SENT)) {
        await fetch(ENDPOINT, { method: 'POST', mode: 'no-cors', keepalive: true, headers: { 'Content-Type': 'text/plain' }, body: JSON.stringify({ k: TOKEN, ev: records }) });
        const sent = new Set(records.map(({ e }) => e));
        keep(load().filter(({ e }) => !sent.has(e)));
      }
    } catch {
      // つながらなかった。ためたものは残っている
    } finally {
      isSending = false;
    }
  };

  const tell = (text) => setTimeout(() => alert(text), 300);

  window.addEventListener('ygis:usage', ({ detail: { version } }) => {
    try {
      if (command === 'me') {
        localStorage.setItem(OFF, '1');
        add('me', version);
        tell('この端末は、利用状況に数えないようにしました。');
      } else if (command === 'on') {
        localStorage.removeItem(OFF);
        add('notme', version);
        tell('この端末を、また利用状況に数えるようにしました。');
      } else if (!localStorage.getItem(OFF)) add('open', version);
      send();
    } catch {
      // ブラウザの中に保存できないときなど。集計しないだけで、アプリはそのまま使える
    }
  });
  window.addEventListener('online', send);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) send(); });
})();
