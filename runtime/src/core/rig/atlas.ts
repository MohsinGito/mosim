/**
 * Texture atlases in the public Spine text format (pages, then regions with bounds, offsets
 * and rotation). A region is where one image sits on a page; whitespace may be stripped.
 */

export interface AtlasPage {
  name: string;
  width: number;
  height: number;
  pma: boolean;
}

export interface Region {
  /** Image key (the attachment's path). */
  name: string;
  page: string;
  /** Packed rect on the page in pixels (unrotated size: w × h is the image as drawn). */
  x: number;
  y: number;
  w: number;
  h: number;
  /** Degrees the image was turned clockwise when packed: 0, 90, 180 or 270. */
  rotate: 0 | 90 | 180 | 270;
  /** Stripped whitespace: offset of the packed part inside the original, from the bottom left. */
  offX: number;
  offY: number;
  origW: number;
  origH: number;
  pageW: number;
  pageH: number;
}

export interface Atlas {
  pages: AtlasPage[];
  regions: Map<string, Region>;
}

const nums = (v: string) => v.split(",").map((s) => Number(s.trim()));

export function parseAtlas(text: string): Atlas {
  const pages: AtlasPage[] = [];
  const regions = new Map<string, Region>();
  let page: AtlasPage | null = null;
  let region: Region | null = null;
  let expectPage = true;
  const finish = () => {
    if (region) {
      if (!region.origW) region.origW = region.w;
      if (!region.origH) region.origH = region.h;
      regions.set(region.name, region);
    }
    region = null;
  };
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) {
      finish();
      expectPage = true;
      continue;
    }
    const colon = line.indexOf(":");
    if (colon < 0) {
      finish();
      if (expectPage || !page) {
        page = { name: line, width: 0, height: 0, pma: false };
        pages.push(page);
        expectPage = false;
      } else {
        region = {
          name: line,
          page: page.name,
          x: 0,
          y: 0,
          w: 0,
          h: 0,
          rotate: 0,
          offX: 0,
          offY: 0,
          origW: 0,
          origH: 0,
          pageW: page.width,
          pageH: page.height,
        };
      }
      continue;
    }
    const key = line.slice(0, colon).trim();
    const value = line.slice(colon + 1).trim();
    if (!region) {
      if (!page) continue;
      if (key === "size") {
        const [w = 0, h = 0] = nums(value);
        page.width = w;
        page.height = h;
      } else if (key === "pma") page.pma = value === "true";
      continue;
    }
    const r: Region = region;
    switch (key) {
      case "bounds": {
        const [x = 0, y = 0, w = 0, h = 0] = nums(value);
        Object.assign(r, { x, y, w, h });
        break;
      }
      case "xy": {
        const [x = 0, y = 0] = nums(value);
        Object.assign(r, { x, y });
        break;
      }
      case "size": {
        const [w = 0, h = 0] = nums(value);
        Object.assign(r, { w, h });
        break;
      }
      case "offsets": {
        const [offX = 0, offY = 0, origW = 0, origH = 0] = nums(value);
        Object.assign(r, { offX, offY, origW, origH });
        break;
      }
      case "offset": {
        const [offX = 0, offY = 0] = nums(value);
        Object.assign(r, { offX, offY });
        break;
      }
      case "orig": {
        const [origW = 0, origH = 0] = nums(value);
        Object.assign(r, { origW, origH });
        break;
      }
      case "rotate": {
        const deg = value === "true" ? 90 : value === "false" ? 0 : Number(value);
        r.rotate = ([0, 90, 180, 270].includes(deg) ? deg : 0) as Region["rotate"];
        break;
      }
    }
  }
  finish();
  for (const r of regions.values()) {
    const p = pages.find((x) => x.name === r.page);
    if (p) {
      r.pageW = p.width;
      r.pageH = p.height;
    }
  }
  return { pages, regions };
}

/** A whole image as its own page (parts PNGs). */
export function imageRegion(name: string, width: number, height: number): Region {
  return {
    name,
    page: name,
    x: 0,
    y: 0,
    w: width,
    h: height,
    rotate: 0,
    offX: 0,
    offY: 0,
    origW: width,
    origH: height,
    pageW: width,
    pageH: height,
  };
}

/**
 * Page UV (0..1, v down) of a point given in the packed image's own space: s from left, t from
 * top, both 0..1.
 */
export function regionUV(r: Region, s: number, t: number): [number, number] {
  const pw = r.rotate === 90 || r.rotate === 270 ? r.h : r.w;
  const ph = r.rotate === 90 || r.rotate === 270 ? r.w : r.h;
  let px: number;
  let py: number;
  switch (r.rotate) {
    case 90:
      px = r.x + t * pw;
      py = r.y + (1 - s) * ph;
      break;
    case 180:
      px = r.x + (1 - s) * pw;
      py = r.y + (1 - t) * ph;
      break;
    case 270:
      px = r.x + (1 - t) * pw;
      py = r.y + s * ph;
      break;
    default:
      px = r.x + s * pw;
      py = r.y + t * ph;
  }
  return [px / (r.pageW || 1), py / (r.pageH || 1)];
}

/** Page UV of a point given in the original (unstripped) image's 0..1 space, t from top. */
export function originalUV(r: Region, u: number, v: number): [number, number] {
  const s = (u * r.origW - r.offX) / (r.w || 1);
  const top = r.origH - r.offY - r.h;
  const t = (v * r.origH - top) / (r.h || 1);
  return regionUV(r, s, t);
}
