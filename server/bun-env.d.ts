// No bun-types in this repo: only what Klin calls.
interface ImportMeta { dir: string; main: boolean }
interface BunSocket<T> { data: T; send(d: string | Uint8Array): void; close(): void }
interface BunServer { upgrade(req: Request, o: { data: unknown }): boolean }
interface BunTerminal { write(d: string): number; resize(cols: number, rows: number): void; close(): void }
declare const Bun: {
  which(cmd: string): string | null;
  sleep(ms: number): Promise<void>;
  file(path: string): Blob;
  stdin: Blob;
  spawn(cmd: string[], o: {
    env?: Record<string, string | undefined>;
    terminal?: { cols: number; rows: number; name?: string; data(t: BunTerminal, d: Uint8Array): void };
  }): { exited: Promise<number>; kill(): void; terminal?: BunTerminal };
  serve<T = undefined>(o: {
    port: number;
    hostname: string;
    idleTimeout?: number;
    websocket?: {
      open?(ws: BunSocket<T>): void | Promise<void>;
      message(ws: BunSocket<T>, m: string | Uint8Array): void;
      close?(ws: BunSocket<T>): void;
    };
    fetch(req: Request, server: BunServer): Response | undefined | Promise<Response | undefined>;
  }): unknown;
  build(o: { entrypoints: string[]; target: string; format: string; minify?: boolean }): Promise<{ success: boolean; outputs: Blob[]; logs: unknown[] }>;
};
