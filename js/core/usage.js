/**
 * 利用状況の集計の出口。「アプリが使われているか」が分かればよいので、数えるのは起動した回数だけ（操作の内容は記録しない）。
 *  ここでは画面の中で合図（ygis:usage）を出すだけ。js/usage-report.js が受け取って、匿名で集計する（仕様は アプリ変更メモ.md の 6）。
 */
export const countStart = () => window.dispatchEvent(new CustomEvent('ygis:usage', { detail: { name: 'app_start', version: self.YGIS_VERSION } }));
