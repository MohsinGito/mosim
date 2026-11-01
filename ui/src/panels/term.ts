import '@xterm/xterm/css/xterm.css';
import { FitAddon } from '@xterm/addon-fit';
import { WebglAddon } from '@xterm/addon-webgl';
import { Terminal } from '@xterm/xterm';

// One agent job as a real terminal: its Claude Code session in tmux, the same as running it in the project.
// Mounts into `el`; closing it detaches, and the session keeps running.
export function termPanel(el: HTMLElement, id: string) {
  el.innerHTML = `<div class="term-host" data-term></div>`;
  const host = el.querySelector('[data-term]') as HTMLElement;
  // tmux keeps the scrollback (mouse on), so xterm needs none, and fit stops reserving a scrollbar's width.
  const xterm = new Terminal({ macOptionIsMeta: true, scrollback: 0 });
  const fit = new FitAddon();
  xterm.loadAddon(fit);
  xterm.open(host);
  // Draw on the GPU: the default DOM renderer can't keep up with Claude Code's redraws.
  // Falls back to the DOM if WebGL isn't available or its context is lost.
  try {
    const gl = new WebglAddon();
    gl.onContextLoss(() => gl.dispose());
    xterm.loadAddon(gl);
  } catch {}

  let ws: WebSocket | null = null;
  let done = false;
  const send = (m: object) => ws?.readyState === WebSocket.OPEN && ws.send(JSON.stringify(m));
  const connect = () => {
    if (host.clientWidth) fit.fit();
    const proto = location.protocol === 'https:' ? 'wss' : 'ws';
    ws = new WebSocket(`${proto}://${location.host}/api/term?id=${encodeURIComponent(id)}&cols=${xterm.cols}&rows=${xterm.rows}`);
    ws.binaryType = 'arraybuffer';
    ws.onmessage = (e) => xterm.write(typeof e.data === 'string' ? e.data : new Uint8Array(e.data));
    ws.onclose = () => {
      ws = null;
      if (!done) xterm.write('\r\n\x1b[2m[Klin] Session closed. Press any key to open it again.\x1b[0m\r\n');
    };
  };
  xterm.onData((i) => (ws ? send({ i }) : connect()));
  xterm.onResize(({ cols, rows }) => send({ r: [cols, rows] }));
  // Hidden tabs measure 0: fit only once there's room.
  const ro = new ResizeObserver(() => host.clientWidth && fit.fit());
  ro.observe(host);
  connect();

  return {
    focus: () => xterm.focus(),
    close: () => {
      done = true;
      ro.disconnect();
      ws?.close();
      xterm.dispose();
    },
  };
}
