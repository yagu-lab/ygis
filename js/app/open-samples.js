/** 付属のサンプルデータを取り寄せて、読み込む（取り寄せたものは、sw.js が端末に残すので、2回目からは通信しない） */
import { bytes } from '../core/format.js';
import { Problem } from '../core/problem.js';
import { sampleOf } from '../core/samples.js';
import { notify } from '../ui/messages.js';
import { askSamples } from '../ui/sample-dialog.js';

/** 1つのファイルを取り寄せる → 中身。onSize(全体のバイト数)：届き始めたとき、onBytes(バイト数)：届くたび */
async function fetchFile(address, { signal, onSize, onBytes }) {
  const response = await fetch(address, { signal });
  if (!response.ok) throw new Error(response.status);
  onSize(+response.headers.get('content-length'));
  const count = new TransformStream({ transform(chunk, out) { onBytes(chunk.byteLength); out.enqueue(chunk); } });
  return new Response(response.body.pipeThrough(count)).blob();
}

/** 付属のサンプルを取り寄せる → open-files.js の entry の一覧（本体と、一緒に使うファイル）。url は、.ygis に記録されていたものでもよい。signal：中止の合図、onSize・onBytes：fetchFile と同じ */
export async function fetchSample(url, { signal, onSize = () => {}, onBytes = () => {} } = {}) {
  const sample = sampleOf(url);
  if (!sample) throw new Problem('このサンプルデータは、今の版にはありません。');
  return Promise.all([url, ...sample.parts.map((extension) => url.replace(/[^.]+$/, extension))].map(async (address) => {
    const blob = await fetchFile(address, { signal, onSize, onBytes }).catch(() => {
      signal?.throwIfAborted();
      throw new Problem('サンプルデータを取り寄せられません。インターネットにつながる所で、もう一度お試しください。');
    });
    return { url, name: sample.name, credit: sample.credit, file: new File([blob], address.slice(address.lastIndexOf('/') + 1)), handle: null };
  }));
}

/** サンプルデータを、選んで読み込む */
export async function openSamples(loader) {
  const { project, status } = loader;
  if (loader.isBusy) return;
  const chosen = await askSamples((url) => project.layers.some((layer) => layer.source?.url === url));
  if (!chosen) return;
  const signal = loader.begin();
  let size = 0, got = 0;
  const show = () => { if (!signal.aborted) status.setProgress({ text: `サンプルデータを取り寄せています${size ? `（${bytes(got)} / ${bytes(size)}）` : ''}`, ratio: size ? got / size : 0 }); };
  const watch = { signal, onSize: (value) => { size += value; }, onBytes: (value) => { got = Math.min(size, got + value); show(); } };      // 途中で圧縮して送られるファイルは、届いた量のほうが多くなる
  show();
  const found = (await Promise.all(chosen.map(({ url }) => fetchSample(url, watch).catch(() => null)))).filter(Boolean);
  loader.finish(signal);
  if (signal.aborted) return;
  if (found.length < chosen.length) notify('error', `サンプルデータ${found.length ? 'の一部' : ''}を読み込めませんでした`, 'インターネットにつながる所で、もう一度お試しください。');
  const added = await loader.open(found.flat(), { quiet: true }), has = (kind) => added.some((layer) => sampleOf(layer.source.url).kind === kind);
  if (!added.length) return;
  const way = loader.wayTo(added);
  notify('success', added.length > 1 ? `サンプルデータを ${added.length} 件読み込みました` : `「${added[0].name}」を読み込みました`, [
    has('dem') && '「2D ⇄ 3D」で、立体に切り替わります',
    !project.hasDem && '3D と計測には、サンプルDEM も必要です',
    ...way.lines,
  ].filter(Boolean), way.actions);
}
