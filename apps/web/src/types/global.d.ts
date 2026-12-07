import type { MosimBridge } from "@mosim/desktop/bridge";
import type { DetailedHTMLProps, HTMLAttributes } from "react";

declare global {
  interface Window {
    /** Present only when running inside the Electron shell. */
    mosim?: MosimBridge;
  }

  /** Electron's `<webview>` (desktop only): a page in a process and tab of its own. */
  interface WebviewElement extends HTMLElement {
    /** The browser's own mute for everything the page plays (after `dom-ready`). */
    setAudioMuted(muted: boolean): void;
  }
}

declare module "react" {
  namespace JSX {
    interface IntrinsicElements {
      webview: DetailedHTMLProps<HTMLAttributes<WebviewElement>, WebviewElement> & {
        src?: string;
      };
    }
  }
}
