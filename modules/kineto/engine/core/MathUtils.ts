export class MathUtils {
  static epsilon = 0.00001;
  static epsilon2 = MathUtils.epsilon * MathUtils.epsilon;
  static PI = 3.1415927;
  static PI2 = MathUtils.PI * 2;
  static invPI2 = 1 / MathUtils.PI2;
  static radiansToDegrees = 180 / MathUtils.PI;
  static radDeg = MathUtils.radiansToDegrees;
  static degreesToRadians = MathUtils.PI / 180;
  static degRad = MathUtils.degreesToRadians;

  static clamp(value: number, min: number, max: number) {
    if (value < min) return min;
    if (value > max) return max;
    return value;
  }

  static cosDeg(degrees: number) {
    return Math.cos(degrees * MathUtils.degRad);
  }

  static sinDeg(degrees: number) {
    return Math.sin(degrees * MathUtils.degRad);
  }

  static atan2Deg(y: number, x: number) {
    return Math.atan2(y, x) * MathUtils.radDeg;
  }

  static signum(value: number): number {
    return value > 0 ? 1 : value < 0 ? -1 : 0;
  }

  static toInt(x: number) {
    return x > 0 ? Math.floor(x) : Math.ceil(x);
  }

  static cbrt(x: number) {
    const y = Math.pow(Math.abs(x), 1 / 3);
    return x < 0 ? -y : y;
  }

  static randomTriangular(min: number, max: number): number {
    return MathUtils.randomTriangularWith(min, max, (min + max) * 0.5);
  }

  static randomTriangularWith(min: number, max: number, mode: number): number {
    const u = Math.random();
    const d = max - min;
    if (u <= (mode - min) / d) return min + Math.sqrt(u * d * (mode - min));
    return max - Math.sqrt((1 - u) * d * (max - mode));
  }

  static isPowerOfTwo(value: number) {
    return value && (value & (value - 1)) === 0;
  }
}

export abstract class Interpolation {
  static readonly linear: Interpolation = new (class extends Interpolation {
    protected applyInternal(a: number): number {
      return a;
    }
  })();

  static readonly smooth: Interpolation = new (class extends Interpolation {
    protected applyInternal(a: number): number {
      return a * a * (3 - 2 * a);
    }
  })();

  static readonly slowFast: Interpolation = new (class extends Interpolation {
    protected applyInternal(a: number): number {
      return a * a;
    }
  })();

  static readonly fastSlow: Interpolation = new (class extends Interpolation {
    protected applyInternal(a: number): number {
      return (a - 1) * (a - 1) * -1 + 1;
    }
  })();

  static readonly circle: Interpolation = new (class extends Interpolation {
    protected applyInternal(a: number): number {
      if (a <= 0.5) {
        a *= 2;
        return (1 - Math.sqrt(1 - a * a)) / 2;
      }
      a--;
      a *= 2;
      return (Math.sqrt(1 - a * a) + 1) / 2;
    }
  })();

  protected abstract applyInternal(a: number): number;

  apply(a: number): number;
  apply(start: number, end: number, a: number): number;
  apply(start: number, end?: number, a?: number): number {
    if (end === undefined || a === undefined) return this.applyInternal(start);
    return start + (end - start) * this.applyInternal(a);
  }
}

export class Pow extends Interpolation {
  protected power = 2;

  constructor(power: number) {
    super();
    this.power = power;
  }

  applyInternal(a: number): number {
    if (a <= 0.5) return Math.pow(a * 2, this.power) / 2;
    return Math.pow((a - 1) * 2, this.power) / (this.power % 2 === 0 ? -2 : 2) + 1;
  }
}

export class PowOut extends Pow {
  constructor(power: number) {
    super(power);
  }

  applyInternal(a: number): number {
    return Math.pow(a - 1, this.power) * (this.power % 2 === 0 ? -1 : 1) + 1;
  }
}
