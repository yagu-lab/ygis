/**
 * 起動の段取り。ほかの部品より先に、index.html のはじめで読み込む。
 *  1. 新しい版が裏で届いていれば（sw.js）、切り替えて、開き直す
 *  2. 起動に要る部品（js/files.js の start）を、まとめて取り寄せる（main.js から順にたどると、取り寄せの待ち時間が、段の数だけ重なるため）
 *  3. js/main.js を始める。始められなければ、ファイルが欠けているか、新旧が混ざっているとみて、1度だけ、全部を取り直して開き直す
 *  終わったら、ygis:booted を知らせる（js/splash.js が、起動の画面を閉じる）
 */
(async () => {
  const ANSWER_MS = 5000;              // sw.js の返事が、これより遅ければ、いまの版で開く
  const SWITCHED = 'switched', MENDED = 'mended';      // もう切り替えた・取り直した印（history.state。開き直しても残る）。どちらも、1度だけにする
  const workers = navigator.serviceWorker;
  const isForFile = location.search === '?file';      // .ygis のダブルクリックで開いた（manifest.json の file_handlers）。開き直すと、渡されたファイルをなくすので、切り替えは次のときにする
  const parsed = new Promise((resolve) => { document.addEventListener('DOMContentLoaded', resolve, { once: true }); });

  /** 再読み込みのとき、新しい版が届いていれば、それに移るよう sw.js に頼む。移ったら true（ほかにも YGIS の画面が開いていれば、移らない。閉じて開いたときは、sw.js がもう移っている） */
  const switchVersion = () => new Promise((resolve) => {
    if (!/\?[34]$/.test(workers?.controller?.scriptURL) || history.state || isForFile) {       // 0.65 までの sw.js は、答えない
      resolve(false);
      return;
    }
    const { port1, port2 } = new MessageChannel();
    port1.onmessage = ({ data }) => resolve(data);
    setTimeout(resolve, ANSWER_MS, false);
    workers.controller.postMessage(self.YGIS_VERSION, [port2]);
  });

  const restart = (mark) => {
    history.replaceState(mark, '');
    location.reload();
  };

  const preload = () => {
    if (workers?.controller?.scriptURL.endsWith('/sw.js')) return;      // 0.63 までの sw.js が受け持っている間だけは、しない（一度に頼むと、古いファイルが混ざることがあるため）
    for (const href of YGIS_FILES.start) document.head.append(Object.assign(document.createElement('link'), { rel: 'modulepreload', href }));
  };

  const startMain = () => new Promise((resolve, reject) => {
    const script = Object.assign(document.createElement('script'), { type: 'module', src: './js/main.js' });
    const onError = (event) => { if (event.error || event.target === script) reject(event.error ?? new Error('読み込めないファイルがあります')); };
    window.addEventListener('error', onError, true);
    script.onload = () => {            // 始められなかったときも、上の error のあとに届く
      window.removeEventListener('error', onError, true);
      resolve();
    };
    document.body.append(script);
  });

  /** 全部のファイルを公開先から取り直して、開き直す。つながっていなければ、保存したものには触らない */
  const mend = async () => {
    await Promise.all([...YGIS_FILES.start, ...YGIS_FILES.others].map(async (file) => {
      const response = await fetch(file, { cache: 'reload' });
      if (!response.ok) throw new Error(`${file}（${response.status}）`);
      await response.blob();
    }));
    for (const name of await self.caches?.keys() ?? []) if (/^ygis-\d/.test(name)) await caches.delete(name);      // アプリの分だけ（背景図のタイルと、サンプルデータは残す）
    restart(MENDED);
  };

  const tell = (text) => {
    document.getElementById('fatal').hidden = false;
    document.getElementById('fatalText').textContent = text;
  };

  if (location.protocol === 'file:') {
    await parsed;
    tell('index.html を直接開くと動きません。「開発用」フォルダの「YGISを起動.command」をダブルクリックするか、公開したページの URL から開いてください。');
  } else {
    if (await switchVersion()) {
      restart(SWITCHED);
      return;
    }
    preload();
    await parsed;
    try {
      await startMain();
      history.replaceState(null, '', location.pathname);
    } catch (error) {
      if (history.state !== MENDED && await mend().then(() => true, () => false)) return;
      tell(`起動できませんでした（${error.message}）。インターネットにつながる所で、もう一度開いてください。`);
    }
  }
  window.dispatchEvent(new Event('ygis:booted'));
})();
