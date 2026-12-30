/**
 * 画面の好み（パネルの幅・座標の表示方法など）をブラウザに覚えておく。
 * 同じ公開先のほかのアプリと混ざらないよう、保存名は必ず「ygis.」で始める。
 */
const PREFIX = 'ygis.';

export function getSetting(key, fallback) {
  try {
    const raw = localStorage.getItem(PREFIX + key);
    return raw === null ? fallback : JSON.parse(raw);
  } catch {
    return fallback;
  }
}

export function setSetting(key, value) {
  try {
    localStorage.setItem(PREFIX + key, JSON.stringify(value));
  } catch { /* 保存できない環境（プライベートブラウズ等）では覚えないだけで、動作には影響しない */ }
}
