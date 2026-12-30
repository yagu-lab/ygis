/**
 * 元ファイルとフォルダへの参照（FileSystemHandle）の置き場所。
 *  参照は .ygis ファイルには書き込めないので、ブラウザの中（IndexedDB）に番号を付けて置き、.ygis にはその番号を書く。
 *  ほかのパソコンで .ygis を開いたときは見つからないので、「データソースの修復」でファイルを選び直してもらう。
 */
const run = (mode, work) => new Promise((resolve, reject) => {
  const opening = indexedDB.open('ygis', 1);
  opening.onupgradeneeded = () => opening.result.createObjectStore('handles');
  opening.onerror = () => reject(opening.error);
  opening.onsuccess = () => {
    const db = opening.result, request = work(db.transaction('handles', mode).objectStore('handles'));
    request.onsuccess = () => { resolve(request.result); db.close(); };
    request.onerror = () => { reject(request.error); db.close(); };
  };
});

/** 参照を置く。置けない環境（プライベートブラウズ等）では、次に開くときに選び直してもらうだけなので、続ける */
export const keepHandle = (key, handle) => run('readwrite', (store) => store.put(handle, key)).catch((error) => console.warn('ファイルの参照を保存できませんでした', error));

export const dropHandle = (key) => run('readwrite', (store) => store.delete(key)).catch(() => null);

export const findHandle = (key) => (key ? run('readonly', (store) => store.get(key)).catch(() => undefined) : Promise.resolve(undefined));
