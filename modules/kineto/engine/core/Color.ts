export class Color {
  public static WHITE = new Color(1, 1, 1, 1);
  public static RED = new Color(1, 0, 0, 1);
  public static GREEN = new Color(0, 1, 0, 1);
  public static BLUE = new Color(0, 0, 1, 1);
  public static MAGENTA = new Color(1, 0, 1, 1);

  constructor(
    public r: number = 0,
    public g: number = 0,
    public b: number = 0,
    public a: number = 0,
  ) {}

  set(r: number, g: number, b: number, a: number) {
    this.r = r;
    this.g = g;
    this.b = b;
    this.a = a;
    return this.clamp();
  }

  setFromColor(c: Color) {
    this.r = c.r;
    this.g = c.g;
    this.b = c.b;
    this.a = c.a;
    return this;
  }

  setFromString(hex: string) {
    hex = hex.charAt(0) === '#' ? hex.substr(1) : hex;
    this.r = parseInt(hex.substr(0, 2), 16) / 255;
    this.g = parseInt(hex.substr(2, 2), 16) / 255;
    this.b = parseInt(hex.substr(4, 2), 16) / 255;
    this.a = hex.length !== 8 ? 1 : parseInt(hex.substr(6, 2), 16) / 255;
    return this;
  }

  add(r: number, g: number, b: number, a: number) {
    this.r += r;
    this.g += g;
    this.b += b;
    this.a += a;
    return this.clamp();
  }

  clamp() {
    if (this.r < 0) this.r = 0;
    else if (this.r > 1) this.r = 1;

    if (this.g < 0) this.g = 0;
    else if (this.g > 1) this.g = 1;

    if (this.b < 0) this.b = 0;
    else if (this.b > 1) this.b = 1;

    if (this.a < 0) this.a = 0;
    else if (this.a > 1) this.a = 1;
    return this;
  }

  static rgba8888ToColor(color: Color, value: number) {
    color.r = ((value & 0xff000000) >>> 24) / 255;
    color.g = ((value & 0x00ff0000) >>> 16) / 255;
    color.b = ((value & 0x0000ff00) >>> 8) / 255;
    color.a = (value & 0x000000ff) / 255;
  }

  static rgb888ToColor(color: Color, value: number) {
    color.r = ((value & 0x00ff0000) >>> 16) / 255;
    color.g = ((value & 0x0000ff00) >>> 8) / 255;
    color.b = (value & 0x000000ff) / 255;
  }

  toRgb888() {
    const hex = (x: number) => `0${(x * 255).toString(16)}`.slice(-2);
    return Number(`0x${hex(this.r)}${hex(this.g)}${hex(this.b)}`);
  }

  static fromString(hex: string, color = new Color()): Color {
    return color.setFromString(hex);
  }
}
