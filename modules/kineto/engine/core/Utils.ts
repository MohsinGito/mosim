import type { Skeleton } from './Skeleton';

export interface StringMap<T> {
  [key: string]: T;
}

export class IntSet {
  array = [] as (number | undefined)[];

  add(value: number): boolean {
    const contains = this.contains(value);
    this.array[value | 0] = value | 0;
    return !contains;
  }

  contains(value: number) {
    return this.array[value | 0] !== undefined;
  }

  remove(value: number) {
    this.array[value | 0] = undefined;
  }

  clear() {
    this.array.length = 0;
  }
}

export class StringSet {
  entries: StringMap<boolean> = {};
  size = 0;

  add(value: string): boolean {
    const contains = this.entries[value];
    this.entries[value] = true;
    if (!contains) {
      this.size++;
      return true;
    }
    return false;
  }

  addAll(values: string[]): boolean {
    const oldSize = this.size;
    for (let i = 0, n = values.length; i < n; i++) this.add(values[i]);
    return oldSize !== this.size;
  }

  contains(value: string) {
    return this.entries[value];
  }

  clear() {
    this.entries = {};
    this.size = 0;
  }
}

export type NumberArrayLike = Array<number> | Float32Array;
export type IntArrayLike = Array<number> | Int16Array;

export interface Disposable {
  dispose(): void;
}

export interface Restorable {
  restore(): void;
}

export class Utils {
  static SUPPORTS_TYPED_ARRAYS = typeof Float32Array !== 'undefined';

  static arrayCopy<T>(
    source: ArrayLike<T>,
    sourceStart: number,
    dest: ArrayLike<T>,
    destStart: number,
    numElements: number,
  ) {
    for (let i = sourceStart, j = destStart; i < sourceStart + numElements; i++, j++) {
      dest[j] = source[i];
    }
  }

  static arrayFill<T>(array: ArrayLike<T>, fromIndex: number, toIndex: number, value: T) {
    for (let i = fromIndex; i < toIndex; i++) array[i] = value;
  }

  static setArraySize<T>(array: Array<T>, size: number, value: any = 0): Array<T> {
    const oldSize = array.length;
    if (oldSize === size) return array;
    array.length = size;
    if (oldSize < size) {
      for (let i = oldSize; i < size; i++) array[i] = value;
    }
    return array;
  }

  static ensureArrayCapacity<T>(array: Array<T>, size: number, value: any = 0): Array<T> {
    if (array.length >= size) return array;
    return Utils.setArraySize(array, size, value);
  }

  static newArray<T>(size: number, defaultValue: T): Array<T> {
    const array: T[] = [];
    for (let i = 0; i < size; i++) array[i] = defaultValue;
    return array;
  }

  static newFloatArray(size: number): NumberArrayLike {
    if (Utils.SUPPORTS_TYPED_ARRAYS) return new Float32Array(size);
    else {
      const array: number[] = [];
      for (let i = 0; i < array.length; i++) array[i] = 0;
      return array;
    }
  }

  static newShortArray(size: number): IntArrayLike {
    if (Utils.SUPPORTS_TYPED_ARRAYS) return new Int16Array(size);
    else {
      const array: number[] = [];
      for (let i = 0; i < array.length; i++) array[i] = 0;
      return array;
    }
  }

  static toFloatArray(array: Array<number>): number[] | Float32Array {
    return Utils.SUPPORTS_TYPED_ARRAYS ? new Float32Array(array) : array;
  }

  static toSinglePrecision(value: number) {
    return Utils.SUPPORTS_TYPED_ARRAYS ? Math.fround(value) : value;
  }

  static contains<T>(array: Array<T>, element: T) {
    for (let i = 0; i < array.length; i++) if (array[i] === element) return true;
    return false;
  }

  static enumValue(type: any, name: string) {
    return type[name[0].toUpperCase() + name.slice(1)];
  }
}

export class DebugUtils {
  static logBones(skeleton: Skeleton) {
    for (let i = 0; i < skeleton.bones.length; i++) {
      const bone = skeleton.bones[i].appliedPose;
      console.log(`${bone.bone.data.name}, ${bone.a}, ${bone.b}, ${bone.c}, ${bone.d}, ${bone.worldX}, ${bone.worldY}`);
    }
  }
}

export class TimeKeeper {
  maxDelta = 0.064;
  framesPerSecond = 0;
  delta = 0;
  totalTime = 0;
  private lastTime = Date.now() / 1000;
  private frameCount = 0;
  private frameTime = 0;

  update() {
    const now = Date.now() / 1000;
    this.delta = now - this.lastTime;
    this.frameTime += this.delta;
    this.totalTime += this.delta;
    if (this.delta > this.maxDelta) this.delta = this.maxDelta;
    this.lastTime = now;

    this.frameCount++;
    if (this.frameTime > 1) {
      this.framesPerSecond = this.frameCount / this.frameTime;
      this.frameTime = 0;
      this.frameCount = 0;
    }
  }
}

export interface ArrayLike<T> {
  length: number;
  [n: number]: T;
}

export class WindowedMean {
  values: Array<number>;
  addedValues = 0;
  lastValue = 0;
  mean = 0;
  dirty = true;

  constructor(windowSize: number = 32) {
    this.values = new Array<number>(windowSize);
  }

  hasEnoughData() {
    return this.addedValues >= this.values.length;
  }

  addValue(value: number) {
    if (this.addedValues < this.values.length) this.addedValues++;
    this.values[this.lastValue++] = value;
    if (this.lastValue > this.values.length - 1) this.lastValue = 0;
    this.dirty = true;
  }

  getMean() {
    if (this.hasEnoughData()) {
      if (this.dirty) {
        let mean = 0;
        for (let i = 0; i < this.values.length; i++) mean += this.values[i];
        this.mean = mean / this.values.length;
        this.dirty = false;
      }
      return this.mean;
    }
    return 0;
  }
}
