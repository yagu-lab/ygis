/**
 * スプラッシュ画面：ページを開いたときに、ロゴの画像（assets/splash.jpg）を、短い時間だけ真ん中に出す。見た目は css/splash.css。
 *  アプリの部品を読み込む前から出すので、ほかの部品を使わずに、index.html のはじめで読み込む。
 *  画像が出てから SHOWN_MS たち、アプリの準備もできたら消える。準備が長引いている間は、下の棒を、ゆっくり進め続ける。クリックかキーか、小窓が開いたとき（.ygis をダブルクリックして起動し、許可を尋ねるなど）は、すぐに閉じる。
 */
(() => {
  const SHOWN_MS = 2200;               // 画像が出てから、消え始めるまで（下の棒も、この時間で進む）
  const FADE_MS = 300, SKIP_MS = 120;  // 消えていく時間：ふつうのとき／すぐに閉じるとき
  const WAIT_MS = 1500;                // 画像がこれより遅いときは、出さない
  const splash = document.getElementById('splash'), image = splash.querySelector('img');
  const after = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });
  const booted = new Promise((resolve) => { window.addEventListener('ygis:booted', resolve, { once: true }); });      // main.js が動き終わったあとに届く（js/boot.js）
  let isClosing = false;

  const close = (ms) => {
    if (isClosing) return;
    isClosing = true;
    window.removeEventListener('keydown', skip);
    document.removeEventListener('beforetoggle', skip, true);
    splash.classList.add('closing');
    splash.animate({ opacity: [1, 0] }, { duration: ms, easing: 'ease-in-out', fill: 'forwards' }).onfinish = () => splash.remove();
  };
  const skip = () => close(SKIP_MS);

  const show = async () => {
    const hasImage = await Promise.race([image.decode().then(() => true, () => false), after(WAIT_MS)]);
    if (!hasImage) {
      skip();
      return;
    }
    splash.style.setProperty('--shown', `${SHOWN_MS}ms`);
    splash.getBoundingClientRect();    // 出る前の見た目を、ここで決めておく（画像がすぐ届いたときに、ふわっと出る動きが省かれないように）
    splash.classList.add('open');
    await after(SHOWN_MS);
    splash.classList.add('waiting');
    await booted;
    close(FADE_MS);
  };

  splash.onclick = skip;
  window.addEventListener('keydown', skip);
  document.addEventListener('beforetoggle', skip, true);
  show();
})();
