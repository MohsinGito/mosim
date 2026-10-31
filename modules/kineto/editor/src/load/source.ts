import { host } from '../core/host';
import { TextureAtlas } from '../../../engine/core/TextureAtlas';

/** Where a skeleton's files come from: the project the server was started with, or an example. */
export interface Source {
  kind: 'project' | 'sample';
  name: string;
  skeleton: string;
  atlas: string;
  /** Save writes back to disk (project only). */
  savable: boolean;
  cast?: string[];
  path?: string;
}

export interface Assets {
  source: Source;
  file: object | Uint8Array;
  atlas: TextureAtlas;
  images: Map<string, HTMLImageElement>;
}

/** Cast mode: the character picked in the top bar rides along on every project request. */
const castQuery = () => {
  const cast = host.params.get('c');
  return cast ? `?c=${encodeURIComponent(cast)}` : '';
};
const api = (path: string) => `${host.base}/api/${path}`;

export const fileUrl = (s: Source, file: string) =>
  api(`files/${s.kind}/${encodeURIComponent(s.name)}/${encodeURIComponent(file)}${s.kind === 'project' ? castQuery() : ''}`);

async function ok(r: Response) {
  if (!r.ok) throw new Error(`${r.url}: ${r.status} ${await r.text()}`);
  return r;
}

export async function projectSource(): Promise<Source> {
  const p = await (await ok(await fetch(api(`project${castQuery()}`)))).json();
  return { kind: 'project', name: p.name, skeleton: p.skeleton, atlas: p.atlas, savable: p.skeleton.endsWith('.json'),
    cast: p.cast, path: p.path };
}

export interface SampleInfo { name: string; skeleton: string; atlas: string }

export interface Samples { samples: SampleInfo[] | null; hasProject: boolean }

/** Examples in examples/ (null when the folder is missing), and whether the server was given a project. */
export async function listSamples(): Promise<Samples> {
  return (await ok(await fetch(api('samples')))).json();
}

export function sampleSource(s: SampleInfo): Source {
  return { kind: 'sample', name: s.name, skeleton: s.skeleton, atlas: s.atlas, savable: false };
}

function image(url: string) {
  return new Promise<HTMLImageElement>((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error(`Image ${url} failed`));
    img.src = url;
  });
}

export async function loadAssets(source: Source): Promise<Assets> {
  const [skel, atlasText] = await Promise.all([
    ok(await fetch(fileUrl(source, source.skeleton))),
    ok(await fetch(fileUrl(source, source.atlas))).then((r) => r.text()),
  ]);
  const file = source.skeleton.endsWith('.skel') ? new Uint8Array(await skel.arrayBuffer()) : await skel.json();
  const atlas = new TextureAtlas(atlasText);
  const images = new Map<string, HTMLImageElement>();
  await Promise.all(atlas.pages.map(async (p) => images.set(p.name, await image(fileUrl(source, p.name)))));
  return { source, file, atlas, images };
}

export async function saveSkeleton(json: unknown) {
  const r = await fetch(api(`skeleton${castQuery()}`), {
    method: 'PUT', body: JSON.stringify(json), headers: { 'content-type': 'application/json' },
  });
  const res = await r.json();
  if (!res.ok) throw new Error(res.error ?? 'Save failed');
  return res.path as string;
}
