/** Loads an image whose pixels can be read (the core serves files with CORS). */
export function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((ok, fail) => {
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.onload = () => ok(img);
    img.onerror = () => fail(new Error("couldn't load the image"));
    img.src = src;
  });
}

/** Bytes as base64 (no `data:` prefix). */
export function bytesBase64(bytes: Uint8Array): string {
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) {
    bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(bin);
}

/** A blob as base64 (no `data:` prefix). */
export async function blobBase64(blob: Blob): Promise<string> {
  return bytesBase64(new Uint8Array(await blob.arrayBuffer()));
}
