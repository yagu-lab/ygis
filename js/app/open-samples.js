/** 付属のサンプルデータを取り寄せて、読み込む */
import { Problem } from '../core/problem.js';
import { sampleOf } from '../core/samples.js';
import { notify } from '../ui/messages.js';
import { askSamples } from '../ui/sample-dialog.js';

/** 付属のサンプルを取り寄せる → open-files.js の entry の一覧（本体と、一緒に使うファイル）。url は、.ygis に記録されていたものでもよい。signal：中止の合図 */
export async function fetchSample(url, signal) {
  const sample = sampleOf(url);
  if (!sample) throw new Problem('このサンプルデータは、今の版にはありません。');
  return Promise.all([url, ...sample.parts.map((extension) => url.replace(/[^.]+$/, extension))].map(async (address) => {
    const response = await fetch(address, { signal }).catch(() => signal?.throwIfAborted());
    if (!response?.ok) throw new Problem('サンプルデータを取り寄せられません。インターネットにつながる所で、もう一度お試しください。');
    return { url, name: sample.name, credit: sample.credit, file: new File([await response.blob()], address.slice(address.lastIndexOf('/') + 1)), handle: null };
  }));
}

/** サンプルデータを、選んで読み込む */
export async function openSamples(loader) {
  const { project, status } = loader;
  if (loader.isBusy) return;
  const chosen = await askSamples((url) => project.layers.some((layer) => layer.source?.url === url));
  if (!chosen) return;
  const signal = loader.begin();
  status.setProgress({ text: 'サンプルデータを読み込んでいます', ratio: 0 });
  const found = (await Promise.all(chosen.map(({ url }) => fetchSample(url, signal).catch(() => null)))).filter(Boolean);
  loader.finish(signal);
  if (signal.aborted) return;
  if (found.length < chosen.length) notify('error', `サンプルデータ${found.length ? 'の一部' : ''}を読み込めませんでした`, 'インターネットにつながる所で、もう一度お試しください。');
  const added = await loader.open(found.flat(), { quiet: true }), has = (kind) => added.some((layer) => sampleOf(layer.source.url).kind === kind);
  if (!added.length) return;
  notify('success', added.length > 1 ? `サンプルデータを ${added.length} 件読み込みました` : `「${added[0].name}」を読み込みました`, [
    has('dem') && '「2D ⇄ 3D」で、立体に切り替わります',
    !project.hasDem && '3D と計測には、サンプルDEM も必要です',
  ].filter(Boolean));
}
