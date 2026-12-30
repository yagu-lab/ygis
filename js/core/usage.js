/**
 * 利用状況の集計の出口。「アプリが使われているか」が分かればよいので、数えるのは起動した回数だけ（操作の内容は記録しない）。
 *  いまは画面の中で合図（ygis:usage）を出すだけで、外部には何も送信しない。解析スレッドの計測コードは、window の 'ygis:usage' を受け取って集計する（仕様は アプリ変更メモ.md）。
 */
export const countStart = () => window.dispatchEvent(new CustomEvent('ygis:usage', { detail: { name: 'app_start', version: self.YGIS_VERSION } }));
