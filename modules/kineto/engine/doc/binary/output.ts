/** Big-endian byte writer matching core BinaryInput. String refs share one table across child outputs. */
export class BinaryOutput {
  private bytes = new Uint8Array(1024);
  private view = new DataView(this.bytes.buffer);
  private size = 0;

  constructor(readonly strings: Map<string, number> = new Map()) {}

  child(): BinaryOutput {
    return new BinaryOutput(this.strings);
  }

  private grow(n: number) {
    if (this.size + n <= this.bytes.length) return;
    let cap = this.bytes.length * 2;
    while (cap < this.size + n) cap *= 2;
    const next = new Uint8Array(cap);
    next.set(this.bytes.subarray(0, this.size));
    this.bytes = next;
    this.view = new DataView(next.buffer);
  }

  byte(v: number) {
    this.grow(1);
    this.bytes[this.size++] = v & 0xff;
  }

  bool(v: boolean) {
    this.byte(v ? 1 : 0);
  }

  int32(v: number) {
    this.grow(4);
    this.view.setInt32(this.size, v | 0);
    this.size += 4;
  }

  float(v: number) {
    this.grow(4);
    this.view.setFloat32(this.size, v);
    this.size += 4;
  }

  /** Varint; negatives take 5 bytes unless zigzagged (`optimizePositive` false). */
  int(v: number, optimizePositive = true) {
    let u = (optimizePositive ? v | 0 : ((v << 1) ^ (v >> 31))) >>> 0;
    for (let i = 0; i < 4 && u > 0x7f; i++) {
      this.byte((u & 0x7f) | 0x80);
      u >>>= 7;
    }
    this.byte(u);
  }

  /** Each UTF-16 unit as 1-3 bytes: the reader decodes per unit, so surrogates round-trip. */
  string(s: string | null | undefined) {
    if (s == null) return this.int(0);
    const enc: number[] = [];
    for (let i = 0; i < s.length; i++) {
      const c = s.charCodeAt(i);
      if (c < 0x80) enc.push(c);
      else if (c < 0x800) enc.push(0xc0 | (c >> 6), 0x80 | (c & 0x3f));
      else enc.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 0x3f), 0x80 | (c & 0x3f));
    }
    this.int(enc.length + 1);
    for (const b of enc) this.byte(b);
  }

  stringRef(s: string | null | undefined) {
    if (s == null) return this.int(0);
    let i = this.strings.get(s);
    if (i === undefined) this.strings.set(s, (i = this.strings.size));
    this.int(i + 1);
  }

  append(other: BinaryOutput) {
    this.grow(other.size);
    this.bytes.set(other.bytes.subarray(0, other.size), this.size);
    this.size += other.size;
  }

  toBytes(): Uint8Array {
    return this.bytes.slice(0, this.size);
  }
}
