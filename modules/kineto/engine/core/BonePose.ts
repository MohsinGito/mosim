import type { Bone } from './Bone';
import { Inherit } from './BoneData';
import type { Physics } from './Physics';
import type { Pose } from './Pose';
import type { Skeleton } from './Skeleton';
import type { Update } from './Update';
import { MathUtils } from './MathUtils';
import { type Vector2 } from './Vector2';

export class BonePose implements Pose<BonePose>, Update {
  bone!: Bone;
  x = 0;
  y = 0;
  rotation = 0;
  scaleX = 0;
  scaleY = 0;
  shearX = 0;
  shearY = 0;
  inherit = Inherit.Normal;
  a = 0;
  b = 0;
  c = 0;
  d = 0;
  worldY = 0;
  worldX = 0;
  world = 0;
  local = 0;

  set(pose: BonePose): void {
    if (pose == null) throw new Error('pose cannot be null.');
    this.x = pose.x;
    this.y = pose.y;
    this.rotation = pose.rotation;
    this.scaleX = pose.scaleX;
    this.scaleY = pose.scaleY;
    this.shearX = pose.shearX;
    this.shearY = pose.shearY;
    this.inherit = pose.inherit;
  }

  setPosition(x: number, y: number): void {
    this.x = x;
    this.y = y;
  }

  setScale(scaleX: number, scaleY: number): void;
  setScale(scale: number): void;
  setScale(scaleOrX: number, scaleY?: number): void {
    this.scaleX = scaleOrX;
    this.scaleY = scaleY === undefined ? scaleOrX : scaleY;
  }

  public getInherit(): Inherit {
    return this.inherit;
  }

  public setInherit(inherit: Inherit): void {
    if (inherit == null) throw new Error('inherit cannot be null.');
    this.inherit = inherit;
  }

  public update(skeleton: Skeleton, _physics: Physics): void {
    if (this.world !== skeleton._update) this.updateWorldTransform(skeleton);
  }

  updateWorldTransform(skeleton: Skeleton): void {
    if (this.local === skeleton._update) this.updateLocalTransform(skeleton);
    else this.world = skeleton._update;

    const rotation = this.rotation;
    const scaleX = this.scaleX;
    const scaleY = this.scaleY;
    const shearX = this.shearX;
    const shearY = this.shearY;
    if (!this.bone.parent) {
      const sx = skeleton.scaleX,
        sy = skeleton.scaleY;
      const rx = (rotation + shearX) * MathUtils.degRad;
      const ry = (rotation + 90 + shearY) * MathUtils.degRad;
      this.a = Math.cos(rx) * scaleX * sx;
      this.b = Math.cos(ry) * scaleY * sx;
      this.c = Math.sin(rx) * scaleX * sy;
      this.d = Math.sin(ry) * scaleY * sy;
      this.worldX = this.x * sx + skeleton.x;
      this.worldY = this.y * sy + skeleton.y;
      return;
    }

    const parent = this.bone.parent.appliedPose;
    let pa = parent.a,
      pb = parent.b,
      pc = parent.c,
      pd = parent.d;
    this.worldX = pa * this.x + pb * this.y + parent.worldX;
    this.worldY = pc * this.x + pd * this.y + parent.worldY;

    switch (this.inherit) {
      case Inherit.Normal: {
        const rx = (rotation + shearX) * MathUtils.degRad;
        const ry = (rotation + 90 + shearY) * MathUtils.degRad;
        const la = Math.cos(rx) * scaleX;
        const lb = Math.cos(ry) * scaleY;
        const lc = Math.sin(rx) * scaleX;
        const ld = Math.sin(ry) * scaleY;
        this.a = pa * la + pb * lc;
        this.b = pa * lb + pb * ld;
        this.c = pc * la + pd * lc;
        this.d = pc * lb + pd * ld;
        return;
      }
      case Inherit.OnlyTranslation: {
        const sx = skeleton.scaleX,
          sy = skeleton.scaleY;
        const rx = (rotation + shearX) * MathUtils.degRad;
        const ry = (rotation + 90 + shearY) * MathUtils.degRad;
        this.a = Math.cos(rx) * scaleX * sx;
        this.b = Math.cos(ry) * scaleY * sx;
        this.c = Math.sin(rx) * scaleX * sy;
        this.d = Math.sin(ry) * scaleY * sy;
        break;
      }
      case Inherit.NoRotationOrReflection: {
        const sx = skeleton.scaleX,
          sy = skeleton.scaleY,
          sxi = 1 / sx,
          syi = 1 / sy;
        pa *= sxi;
        pc *= syi;
        let s = pa * pa + pc * pc;
        let r = 0;
        if (s > MathUtils.epsilon2) {
          s = Math.abs(pa * pd * syi - pb * sxi * pc) / s;
          pb = pc * s;
          pd = pa * s;
          r = rotation - MathUtils.atan2Deg(pc, pa);
        } else {
          pa = 0;
          pc = 0;
          r = rotation - 90 + MathUtils.atan2Deg(pd, pb);
        }
        const rx = (r + shearX) * MathUtils.degRad;
        const ry = (r + shearY + 90) * MathUtils.degRad;
        const la = Math.cos(rx) * scaleX;
        const lb = Math.cos(ry) * scaleY;
        const lc = Math.sin(rx) * scaleX;
        const ld = Math.sin(ry) * scaleY;
        this.a = (pa * la - pb * lc) * sx;
        this.b = (pa * lb - pb * ld) * sx;
        this.c = (pc * la + pd * lc) * sy;
        this.d = (pc * lb + pd * ld) * sy;
        break;
      }
      case Inherit.NoScale:
      case Inherit.NoScaleOrReflection: {
        const sx = skeleton.scaleX,
          sy = skeleton.scaleY,
          sxi = 1 / sx,
          syi = 1 / sy;
        const r = rotation * MathUtils.degRad,
          cos = Math.cos(r),
          sin = Math.sin(r);
        let za = (pa * cos + pb * sin) * sxi;
        let zc = (pc * cos + pd * sin) * syi;
        const s = 1 / Math.sqrt(za * za + zc * zc);
        za *= s;
        zc *= s;
        let zb = -zc,
          zd = za;
        if (this.inherit === Inherit.NoScale && pa * pd - pb * pc < 0 !== (sx < 0 !== sy < 0)) {
          zb = -zb;
          zd = -zd;
        }
        const rx = shearX * MathUtils.degRad;
        const ry = (90 + shearY) * MathUtils.degRad;
        const la = Math.cos(rx) * scaleX;
        const lb = Math.cos(ry) * scaleY;
        const lc = Math.sin(rx) * scaleX;
        const ld = Math.sin(ry) * scaleY;
        this.a = (za * la + zb * lc) * sx;
        this.b = (za * lb + zb * ld) * sx;
        this.c = (zc * la + zd * lc) * sy;
        this.d = (zc * lb + zd * ld) * sy;
        break;
      }
    }
  }

  public updateLocalTransform(skeleton: Skeleton): void {
    this.local = 0;
    this.world = skeleton._update;

    const sx = skeleton.scaleX,
      sy = skeleton.scaleY;
    if (!this.bone.parent) {
      const sxi = 1 / sx,
        syi = 1 / sy;
      this.x = (this.worldX - skeleton.x) * sxi;
      this.y = (this.worldY - skeleton.y) * syi;
      this.set5(this.a * sxi, this.b * sxi, this.c * syi, this.d * syi, 0);
      return;
    }

    const parent = this.bone.parent.appliedPose;
    let pa = parent.a,
      pb = parent.b,
      pc = parent.c,
      pd = parent.d;
    const pad = pa * pd - pb * pc,
      pid = 1 / (pa * pd - pb * pc);
    const ia = pd * pid,
      ib = pb * pid,
      ic = pc * pid,
      id = pa * pid;
    const dx = this.worldX - parent.worldX,
      dy = this.worldY - parent.worldY;
    this.x = dx * ia - dy * ib;
    this.y = dy * id - dx * ic;

    switch (this.inherit) {
      case Inherit.Normal:
        this.set5(
          ia * this.a - ib * this.c,
          ia * this.b - ib * this.d,
          id * this.c - ic * this.a,
          id * this.d - ic * this.b,
          0,
        );
        break;
      case Inherit.OnlyTranslation: {
        const sxi = 1 / sx,
          syi = 1 / sy;
        this.set5(this.a * sxi, this.b * sxi, this.c * syi, this.d * syi, 0);
        break;
      }
      case Inherit.NoRotationOrReflection: {
        const sxi = 1 / sx,
          syi = 1 / sy;
        pa *= sxi;
        pc *= syi;
        const wa = this.a * sxi,
          wb = this.b * sxi,
          wc = this.c * syi,
          wd = this.d * syi;
        const s = 1 / (pa * pa + pc * pc),
          det = 1 / Math.abs(pad * sxi * syi);
        this.set5(
          (pa * wa + pc * wc) * s,
          (pa * wb + pc * wd) * s,
          (pa * wc - pc * wa) * det,
          (pa * wd - pc * wb) * det,
          MathUtils.atan2Deg(pc, pa),
        );
        break;
      }
      case Inherit.NoScale:
      case Inherit.NoScaleOrReflection: {
        const sxi = 1 / sx,
          syi = 1 / sy;
        const wa = this.a * sxi,
          wb = this.b * sxi,
          wc = this.c * syi,
          wd = this.d * syi;
        let tx = pd * this.a - pb * this.c,
          ty = pa * this.c - pc * this.a;
        if (pad < 0) {
          tx = -tx;
          ty = -ty;
        }
        let r = MathUtils.atan2Deg(ty, tx);
        this.rotation = r;
        r *= MathUtils.degRad;
        const cos = Math.cos(r),
          sin = Math.sin(r);
        let za = (pa * cos + pb * sin) * sxi;
        let zc = (pc * cos + pd * sin) * syi;
        const s = 1 / Math.sqrt(za * za + zc * zc);
        za *= s;
        zc *= s;
        const si = this.inherit === Inherit.NoScale && pad < 0 !== (sx < 0 !== sy < 0) ? -1 : 1;
        this.set4(za * wa + zc * wc, za * wb + zc * wd, (za * wc - zc * wa) * si, (za * wd - zc * wb) * si);
      }
    }
  }

  private set4(ra: number, rb: number, rc: number, rd: number): void {
    const x = ra * ra + rc * rc,
      y = rb * rb + rd * rd;
    if (x > MathUtils.epsilon2) {
      this.shearX = MathUtils.atan2Deg(rc, ra);
      this.scaleX = Math.sqrt(x);
    } else {
      this.shearX = 0;
      this.scaleX = 0;
    }
    this.scaleY = Math.sqrt(y);
    if (y > MathUtils.epsilon2) {
      this.shearY = MathUtils.atan2Deg(rd, rb);
      if (ra * rd - rb * rc < 0) {
        this.scaleY = -this.scaleY;
        this.shearY += 90;
      } else this.shearY -= 90;
      if (this.shearY > 180) this.shearY -= 360;
      else if (this.shearY <= -180) this.shearY += 360;
    } else this.shearY = 0;
  }

  private set5(ra: number, rb: number, rc: number, rd: number, ro: number): void {
    this.shearX = 0;
    const x = ra * ra + rc * rc,
      y = rb * rb + rd * rd;
    if (x > MathUtils.epsilon2) {
      const r = MathUtils.atan2Deg(rc, ra);
      this.rotation = r + ro;
      this.scaleX = Math.sqrt(x);
      this.scaleY = Math.sqrt(y);
      if (y > MathUtils.epsilon2) {
        this.shearY = MathUtils.atan2Deg(rd, rb);
        if (ra * rd - rb * rc < 0) {
          this.scaleY = -this.scaleY;
          this.shearY += 90 - r;
        } else this.shearY -= 90 + r;
        if (this.shearY > 180) this.shearY -= 360;
        else if (this.shearY <= -180) this.shearY += 360;
      } else this.shearY = 0;
    } else {
      this.scaleX = 0;
      this.scaleY = Math.sqrt(y);
      this.shearY = 0;
      this.rotation = y > MathUtils.epsilon2 ? MathUtils.atan2Deg(rd, rb) - 90 + ro : ro;
    }
  }

  public validateLocalTransform(skeleton: Skeleton): void {
    if (this.local === skeleton._update) this.updateLocalTransform(skeleton);
  }

  modifyLocal(skeleton: Skeleton): void {
    if (this.local === skeleton._update) this.updateLocalTransform(skeleton);
    this.world = 0;
    this.resetWorld(skeleton, skeleton._update);
  }

  modifyWorld(skeleton: Skeleton): void {
    const update = skeleton._update;
    this.local = update;
    this.world = update;
    this.resetWorld(skeleton, update);
  }

  private resetWorld(skeleton: Skeleton, update: number): void {
    const children = this.bone.children;
    for (let i = 0, n = children.length; i < n; i++) {
      const child = children[i].appliedPose;
      if (child.world === update) {
        if (child.local === update) child.updateLocalTransform(skeleton);
        child.world = 0;
        child.resetWorld(skeleton, update);
      }
    }
  }

  public getWorldRotationX(): number {
    return MathUtils.atan2Deg(this.c, this.a);
  }

  public getWorldRotationY(): number {
    return MathUtils.atan2Deg(this.d, this.b);
  }

  public getWorldScaleX(): number {
    return Math.sqrt(this.a * this.a + this.c * this.c);
  }

  public getWorldScaleY(): number {
    return Math.sqrt(this.b * this.b + this.d * this.d);
  }

  public worldToLocal(world: Vector2): Vector2 {
    if (world == null) throw new Error('world cannot be null.');
    const det = this.a * this.d - this.b * this.c;
    const x = world.x - this.worldX,
      y = world.y - this.worldY;
    world.x = (x * this.d - y * this.b) / det;
    world.y = (y * this.a - x * this.c) / det;
    return world;
  }

  public localToWorld(local: Vector2): Vector2 {
    if (local == null) throw new Error('local cannot be null.');
    const x = local.x,
      y = local.y;
    local.x = x * this.a + y * this.b + this.worldX;
    local.y = x * this.c + y * this.d + this.worldY;
    return local;
  }

  public worldToParent(world: Vector2): Vector2 {
    if (world == null) throw new Error('world cannot be null.');
    return this.bone.parent == null ? world : this.bone.parent.appliedPose.worldToLocal(world);
  }

  public parentToWorld(world: Vector2): Vector2 {
    if (world == null) throw new Error('world cannot be null.');
    return this.bone.parent == null ? world : this.bone.parent.appliedPose.localToWorld(world);
  }

  public worldToLocalRotation(worldRotation: number): number {
    worldRotation *= MathUtils.degRad;
    const sin = Math.sin(worldRotation),
      cos = Math.cos(worldRotation);
    return MathUtils.atan2Deg(this.a * sin - this.c * cos, this.d * cos - this.b * sin) + this.rotation - this.shearX;
  }

  localToWorldRotation(localRotation: number): number {
    localRotation = (localRotation - this.rotation - this.shearX) * MathUtils.degRad;
    const sin = Math.sin(localRotation),
      cos = Math.cos(localRotation);
    return MathUtils.atan2Deg(cos * this.c + sin * this.d, cos * this.a + sin * this.b);
  }

  rotateWorld(degrees: number) {
    degrees *= MathUtils.degRad;
    const sin = Math.sin(degrees),
      cos = Math.cos(degrees);
    const ra = this.a,
      rb = this.b;
    this.a = cos * ra - sin * this.c;
    this.b = cos * rb - sin * this.d;
    this.c = sin * ra + cos * this.c;
    this.d = sin * rb + cos * this.d;
  }
}
