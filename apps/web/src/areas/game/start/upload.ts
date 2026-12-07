import type { Source } from "@/generated/Source";
import { coreUrls } from "@/lib/core";

/**
 * Streams a dropped file into a new intake source (`PUT /upload/<project>`). XHR rather than
 * fetch, for upload progress on big app files.
 */
export function uploadSource(
  project: string,
  file: File,
  onProgress: (sent: number, total: number) => void,
): Promise<Source> {
  return upload<Source>(project, file, {}, onProgress);
}

/**
 * Streams a file dropped on Design's Bring anything (`PUT /upload/<project>?for=directions`);
 * answers where it was saved, from the game folder.
 */
export function uploadBrought(
  project: string,
  file: File,
  onProgress: (sent: number, total: number) => void,
): Promise<string> {
  return upload<string>(project, file, { for: "directions" }, onProgress);
}

function upload<T>(
  project: string,
  file: File,
  extra: Record<string, string>,
  onProgress: (sent: number, total: number) => void,
): Promise<T> {
  const query = new URLSearchParams({ name: file.name, ...extra });
  if (coreUrls.token) query.set("token", coreUrls.token);
  const url = `${coreUrls.http}/upload/${encodeURIComponent(project)}?${query}`;
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("PUT", url);
    xhr.setRequestHeader("Content-Type", "application/octet-stream");
    xhr.upload.onprogress = (e) => onProgress(e.loaded, e.lengthComputable ? e.total : file.size);
    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) {
        resolve(JSON.parse(xhr.responseText) as T);
      } else {
        reject(new Error(xhr.responseText || `Upload failed (${xhr.status})`));
      }
    };
    xhr.onerror = () => reject(new Error("Upload failed: the core didn't answer"));
    xhr.send(file);
  });
}

/** `1.2 / 3.4 GB`. */
export function bytesProgress(sent: number, total: number): string {
  const unit = total >= 1e9 ? [1e9, "GB"] : total >= 1e6 ? [1e6, "MB"] : [1e3, "KB"];
  const [div, label] = unit as [number, string];
  return `${(sent / div).toFixed(1)} / ${(total / div).toFixed(1)} ${label}`;
}
