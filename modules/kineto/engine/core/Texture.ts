export enum TextureFilter {
  Nearest = 9728,
  Linear = 9729,
  MipMap = 9987,
  MipMapNearestNearest = 9984,
  MipMapLinearNearest = 9985,
  MipMapNearestLinear = 9986,
  MipMapLinearLinear = 9987,
}

export enum TextureWrap {
  MirroredRepeat = 33648,
  ClampToEdge = 33071,
  Repeat = 10497,
}

export class TextureRegion {
  texture: unknown = null;
  u = 0;
  v = 0;
  u2 = 0;
  v2 = 0;
  width = 0;
  height = 0;
  degrees = 0;
  offsetX = 0;
  offsetY = 0;
  originalWidth = 0;
  originalHeight = 0;
}
