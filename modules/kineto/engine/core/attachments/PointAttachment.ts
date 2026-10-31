import type { BonePose } from '../BonePose';
import { Color } from '../Color';
import { MathUtils } from '../MathUtils';
import { type Vector2 } from '../Vector2';
import { type Attachment, VertexAttachment } from './Attachment';

export class PointAttachment extends VertexAttachment {
  x: number = 0;
  y: number = 0;
  rotation: number = 0;
  color = new Color(0.38, 0.94, 0, 1);

  constructor(name: string) {
    super(name);
  }

  computeWorldPosition(bone: BonePose, point: Vector2) {
    point.x = this.x * bone.a + this.y * bone.b + bone.worldX;
    point.y = this.x * bone.c + this.y * bone.d + bone.worldY;
    return point;
  }

  computeWorldRotation(bone: BonePose) {
    const r = this.rotation * MathUtils.degRad,
      cos = Math.cos(r),
      sin = Math.sin(r);
    const x = cos * bone.a + sin * bone.b;
    const y = cos * bone.c + sin * bone.d;
    return MathUtils.atan2Deg(y, x);
  }

  copy(): Attachment {
    const copy = new PointAttachment(this.name);
    copy.x = this.x;
    copy.y = this.y;
    copy.rotation = this.rotation;
    copy.color.setFromColor(this.color);
    return copy;
  }
}
