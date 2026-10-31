// No bun-types in this repo: only what Klin calls.
interface ImportMeta { dir: string; main: boolean }
declare const Bun: {
  which(cmd: string): string | null;
  sleep(ms: number): Promise<void>;
  file(path: string): Blob;
  serve(o: { port: number; hostname: string; idleTimeout?: number; fetch(req: Request): Response | Promise<Response> }): unknown;
  build(o: { entrypoints: string[]; target: string; format: string; minify?: boolean }): Promise<{ success: boolean; outputs: Blob[]; logs: unknown[] }>;
};
