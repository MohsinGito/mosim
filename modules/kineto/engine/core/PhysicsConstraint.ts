import type { BonePose } from './BonePose';
import { Constraint } from './Constraint';
import { ScaleYMode } from './ConstraintData';
import { Physics } from './Physics';
import type { PhysicsConstraintData } from './PhysicsConstraintData';
import { PhysicsConstraintPose } from './PhysicsConstraintPose';
import { Skeleton } from './Skeleton';
import { MathUtils } from './MathUtils';

export class PhysicsConstraint extends Constraint<PhysicsConstraint, PhysicsConstraintData, PhysicsConstraintPose> {
  bone: BonePose;
  _reset = true;
  ux = 0;
  uy = 0;
  cx = 0;
  cy = 0;
  tx = 0;
  ty = 0;
  xOffset = 0;
  xLag = 0;
  xVelocity = 0;
  yOffset = 0;
  yLag = 0;
  yVelocity = 0;
  rotateOffset = 0;
  rotateLag = 0;
  rotateVelocity = 0;
  scaleOffset = 0;
  scaleLag = 0;
  scaleVelocity = 0;
  remaining = 0;
  lastTime = 0;

  constructor(data: PhysicsConstraintData, skeleton: Skeleton) {
    super(data, new PhysicsConstraintPose(), new PhysicsConstraintPose());
    if (skeleton == null) throw new Error('skeleton cannot be null.');

    this.bone = skeleton.bones[data.bone.index].constrainedPose;
  }

  public copy(skeleton: Skeleton) {
    const copy = new PhysicsConstraint(this.data, skeleton);
    copy.pose.set(this.pose);
    return copy;
  }

  reset(skeleton: Skeleton) {
    this.remaining = 0;
    this.lastTime = skeleton.time;
    this._reset = true;
    this.xOffset = 0;
    this.xLag = 0;
    this.xVelocity = 0;
    this.yOffset = 0;
    this.yLag = 0;
    this.yVelocity = 0;
    this.rotateOffset = 0;
    this.rotateLag = 0;
    this.rotateVelocity = 0;
    this.scaleOffset = 0;
    this.scaleLag = 0;
    this.scaleVelocity = 0;
  }

  translate(x: number, y: number) {
    this.ux -= x;
    this.uy -= y;
    this.cx -= x;
    this.cy -= y;
  }

  rotate(x: number, y: number, degrees: number) {
    const r = degrees * MathUtils.degRad,
      cos = Math.cos(r),
      sin = Math.sin(r);
    const dx = this.cx - x,
      dy = this.cy - y;
    this.translate(dx * cos - dy * sin - dx, dx * sin + dy * cos - dy);
  }

  update(skeleton: Skeleton, physics: Physics) {
    const p = this.appliedPose;
    const mix = p.mix;
    if (mix === 0) return;

    const x = this.data.x > 0,
      y = this.data.y > 0,
      rotateOrShearX = this.data.rotate > 0 || this.data.shearX > 0,
      scaleX = this.data.scaleX > 0;
    const bone = this.bone;
    let l = bone.bone.data.length,
      t = this.data.step,
      z = 0;
    if (physics === Physics.none) return;
    bone.modifyWorld(skeleton);

    switch (physics) {
      case Physics.reset:
        this.reset(skeleton);
      case Physics.update: {
        const delta = Math.max(skeleton.time - this.lastTime, 0),
          aa = this.remaining;
        this.remaining += delta;
        this.lastTime = skeleton.time;

        const bx = bone.worldX,
          by = bone.worldY;
        if (this._reset) {
          this._reset = false;
          this.ux = bx;
          this.uy = by;
        } else {
          let a = this.remaining,
            i = p.inertia,
            f = skeleton.data.referenceScale,
            d = -1,
            m = 0,
            e = 0,
            qx = this.data.limit * delta,
            qy = qx * Math.abs(skeleton.scaleY);
          qx *= Math.abs(skeleton.scaleX);
          if (x || y) {
            if (x) {
              const u = (this.ux - bx) * i;
              this.xOffset += u > qx ? qx : u < -qx ? -qx : u;
              this.ux = bx;
            }
            if (y) {
              const u = (this.uy - by) * i;
              this.yOffset += u > qy ? qy : u < -qy ? -qy : u;
              this.uy = by;
            }
            if (a >= t) {
              const xs = this.xOffset,
                ys = this.yOffset;
              d = p.damping ** (60 * t);
              m = t * p.massInverse;
              e = p.strength;
              const w = f * p.wind,
                g = f * p.gravity;
              const ax = (w * skeleton.windX + g * skeleton.gravityX) * skeleton.scaleX;
              const ay = (w * skeleton.windY + g * skeleton.gravityY) * skeleton.scaleY;
              do {
                if (x) {
                  this.xVelocity += (ax - this.xOffset * e) * m;
                  this.xOffset += this.xVelocity * t;
                  this.xVelocity *= d;
                }
                if (y) {
                  this.yVelocity -= (ay + this.yOffset * e) * m;
                  this.yOffset += this.yVelocity * t;
                  this.yVelocity *= d;
                }
                a -= t;
              } while (a >= t);
              this.xLag = this.xOffset - xs;
              this.yLag = this.yOffset - ys;
            }
            z = Math.max(0, 1 - a / t);
            if (x) bone.worldX += (this.xOffset - this.xLag * z) * mix * this.data.x;
            if (y) bone.worldY += (this.yOffset - this.yLag * z) * mix * this.data.y;
          }
          if (rotateOrShearX || scaleX) {
            let ca = Math.atan2(bone.c, bone.a),
              c = 0,
              s = 0,
              mr = 0,
              dx = this.cx - bone.worldX,
              dy = this.cy - bone.worldY;
            if (dx > qx) dx = qx;
            else if (dx < -qx) dx = -qx;
            if (dy > qy) dy = qy;
            else if (dy < -qy) dy = -qy;
            a = this.remaining;
            if (rotateOrShearX) {
              mr = (this.data.rotate + this.data.shearX) * mix;
              z = this.rotateLag * Math.max(0, 1 - aa / t);
              let r = Math.atan2(dy + this.ty, dx + this.tx) - ca - (this.rotateOffset - z) * mr;
              this.rotateOffset += (r - Math.ceil(r * MathUtils.invPI2 - 0.5) * MathUtils.PI2) * i;
              r = (this.rotateOffset - z) * mr + ca;
              c = Math.cos(r);
              s = Math.sin(r);
              if (scaleX) {
                r = l * bone.getWorldScaleX();
                if (r > 0) this.scaleOffset += ((dx * c + dy * s) * i) / r;
              }
            } else {
              c = Math.cos(ca);
              s = Math.sin(ca);
              const r = l * bone.getWorldScaleX() - this.scaleLag * Math.max(0, 1 - aa / t);
              if (r > 0) this.scaleOffset += ((dx * c + dy * s) * i) / r;
            }
            if (a >= t) {
              if (d === -1) {
                d = p.damping ** (60 * t);
                m = t * p.massInverse;
                e = p.strength;
              }
              const ax = p.wind * skeleton.windX + p.gravity * skeleton.gravityX;
              const ay = (p.wind * skeleton.windY + p.gravity * skeleton.gravityY) * Skeleton.yDir;
              const rs = this.rotateOffset,
                ss = this.scaleOffset,
                h = l / f;
              while (true) {
                a -= t;
                if (scaleX) {
                  this.scaleVelocity += (ax * c - ay * s - this.scaleOffset * e) * m;
                  this.scaleOffset += this.scaleVelocity * t;
                  this.scaleVelocity *= d;
                }
                if (rotateOrShearX) {
                  this.rotateVelocity -= ((ax * s + ay * c) * h + this.rotateOffset * e) * m;
                  this.rotateOffset += this.rotateVelocity * t;
                  this.rotateVelocity *= d;
                  if (a < t) break;
                  const r = this.rotateOffset * mr + ca;
                  c = Math.cos(r);
                  s = Math.sin(r);
                } else if (a < t) break;
              }
              this.rotateLag = this.rotateOffset - rs;
              this.scaleLag = this.scaleOffset - ss;
            }
            z = Math.max(0, 1 - a / t);
          }
          this.remaining = a;
        }
        this.cx = bone.worldX;
        this.cy = bone.worldY;
        break;
      }
      case Physics.pose:
        z = Math.max(0, 1 - this.remaining / t);
        if (x) bone.worldX += (this.xOffset - this.xLag * z) * mix * this.data.x;
        if (y) bone.worldY += (this.yOffset - this.yLag * z) * mix * this.data.y;
    }

    if (rotateOrShearX) {
      let o = (this.rotateOffset - this.rotateLag * z) * mix,
        s = 0,
        c = 0,
        a = 0;
      if (this.data.shearX > 0) {
        let r = 0;
        if (this.data.rotate > 0) {
          r = o * this.data.rotate;
          s = Math.sin(r);
          c = Math.cos(r);
          a = bone.b;
          bone.b = c * a - s * bone.d;
          bone.d = s * a + c * bone.d;
        }
        r += o * this.data.shearX;
        s = Math.sin(r);
        c = Math.cos(r);
        a = bone.a;
        bone.a = c * a - s * bone.c;
        bone.c = s * a + c * bone.c;
      } else {
        o *= this.data.rotate;
        s = Math.sin(o);
        c = Math.cos(o);
        a = bone.a;
        bone.a = c * a - s * bone.c;
        bone.c = s * a + c * bone.c;
        a = bone.b;
        bone.b = c * a - s * bone.d;
        bone.d = s * a + c * bone.d;
      }
    }
    if (scaleX) {
      let s = 1 + (this.scaleOffset - this.scaleLag * z) * mix * this.data.scaleX;
      bone.a *= s;
      bone.c *= s;
      switch (this.data.scaleYMode) {
        case ScaleYMode.Uniform:
          bone.b *= s;
          bone.d *= s;
          break;
        case ScaleYMode.Volume:
          s = Math.abs(s);
          s = s >= 0.7 ? 1 / s : 4 - 3.67347 * s;
          bone.b *= s;
          bone.d *= s;
      }
    }
    if (physics !== Physics.pose) {
      this.tx = l * bone.a;
      this.ty = l * bone.c;
    }
  }

  sort(skeleton: Skeleton) {
    const bone = this.bone.bone;
    skeleton.sortBone(bone);
    skeleton._updateCache.push(this);
    skeleton.sortReset(bone.children);
    skeleton.constrained(bone);
  }

  isSourceActive() {
    return this.bone.bone.active;
  }
}
