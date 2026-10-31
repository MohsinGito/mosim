import { ScaleYMode } from '../ConstraintData';
import { IkConstraintData } from '../IkConstraintData';
import { PathConstraintData, PositionMode, SpacingMode } from '../PathConstraintData';
import { PhysicsConstraintData } from '../PhysicsConstraintData';
import { SkeletonData } from '../SkeletonData';
import { SliderData } from '../SliderData';
import {
  type FromProperty,
  FromRotate,
  FromScaleX,
  FromScaleY,
  FromShearY,
  FromX,
  FromY,
  type ToProperty,
  ToRotate,
  ToScaleX,
  ToScaleY,
  ToShearY,
  ToX,
  ToY,
  TransformConstraintData,
} from '../TransformConstraintData';
import type { BinaryInput } from './BinaryInput';
import {
  CONSTRAINT_IK,
  CONSTRAINT_PATH,
  CONSTRAINT_TRANSFORM,
  CONSTRAINT_PHYSICS,
  CONSTRAINT_SLIDER,
} from './timelines';

export function readBinaryConstraints(
  input: BinaryInput,
  skeletonData: SkeletonData,
  constraintCount: number,
  scale: number,
  nonessential: boolean,
) {
  const constraints = skeletonData.constraints;
  const bones = skeletonData.bones;
  for (let i = 0; i < constraintCount; i++) {
    const name = input.readString();
    if (!name) throw new Error('Constraint data name must not be null.');
    let nn: number;
    switch (input.readByte()) {
      case CONSTRAINT_IK: {
        const data = new IkConstraintData(name);
        nn = input.readInt(true);
        for (let ii = 0; ii < nn; ii++) data.bones.push(bones[input.readInt(true)]);
        data.target = bones[input.readInt(true)];
        const flags = input.readByte();
        data.skinRequired = (flags & 1) !== 0;
        if ((flags & 2) !== 0) data.scaleYMode = input.readUnsignedByte();
        const setup = data.setupPose;
        setup.bendDirection = (flags & 4) !== 0 ? -1 : 1;
        setup.compress = (flags & 8) !== 0;
        setup.stretch = (flags & 16) !== 0;
        if ((flags & 32) !== 0) setup.mix = (flags & 64) !== 0 ? input.readFloat() : 1;
        if ((flags & 128) !== 0) setup.softness = input.readFloat() * scale;
        constraints.push(data);
        break;
      }
      case CONSTRAINT_TRANSFORM: {
        const data = new TransformConstraintData(name);
        nn = input.readInt(true);
        for (let ii = 0; ii < nn; ii++) data.bones.push(bones[input.readInt(true)]);
        data.source = bones[input.readInt(true)];
        let flags = input.readUnsignedByte();
        data.skinRequired = (flags & 1) !== 0;
        data.localSource = (flags & 2) !== 0;
        data.localTarget = (flags & 4) !== 0;
        data.additive = (flags & 8) !== 0;
        data.clamp = (flags & 16) !== 0;

        nn = flags >> 5;
        for (let ii = 0, tn: number; ii < nn; ii++) {
          let fromScale = 1;
          let from: FromProperty | null;
          switch (input.readByte()) {
            case 0:
              from = new FromRotate();
              break;
            case 1: {
              fromScale = scale;
              from = new FromX();
              break;
            }
            case 2: {
              fromScale = scale;
              from = new FromY();
              break;
            }
            case 3:
              from = new FromScaleX();
              break;
            case 4:
              from = new FromScaleY();
              break;
            case 5:
              from = new FromShearY();
              break;
            default:
              from = null;
          }
          if (!from) continue;
          from.offset = input.readFloat() * fromScale;
          tn = input.readByte();
          for (let t = 0; t < tn; t++) {
            let toScale = 1;
            let to: ToProperty | null;
            switch (input.readByte()) {
              case 0:
                to = new ToRotate();
                break;
              case 1: {
                toScale = scale;
                to = new ToX();
                break;
              }
              case 2: {
                toScale = scale;
                to = new ToY();
                break;
              }
              case 3:
                to = new ToScaleX();
                break;
              case 4:
                to = new ToScaleY();
                break;
              case 5:
                to = new ToShearY();
                break;
              default:
                to = null;
            }
            if (!to) continue;
            to.offset = input.readFloat() * toScale;
            to.max = input.readFloat() * toScale;
            to.scale = (input.readFloat() * toScale) / fromScale;
            from.to[t] = to;
          }
          data.properties[ii] = from;
        }
        flags = input.readByte();
        if ((flags & 1) !== 0) data.offsets[TransformConstraintData.ROTATION] = input.readFloat();
        if ((flags & 2) !== 0) data.offsets[TransformConstraintData.X] = input.readFloat() * scale;
        if ((flags & 4) !== 0) data.offsets[TransformConstraintData.Y] = input.readFloat() * scale;
        if ((flags & 8) !== 0) data.offsets[TransformConstraintData.SCALEX] = input.readFloat();
        if ((flags & 16) !== 0) data.offsets[TransformConstraintData.SCALEY] = input.readFloat();
        if ((flags & 32) !== 0) data.offsets[TransformConstraintData.SHEARY] = input.readFloat();
        flags = input.readByte();
        const setup = data.setupPose;
        if ((flags & 1) !== 0) setup.mixRotate = input.readFloat();
        if ((flags & 2) !== 0) setup.mixX = input.readFloat();
        if ((flags & 4) !== 0) setup.mixY = input.readFloat();
        if ((flags & 8) !== 0) setup.mixScaleX = input.readFloat();
        if ((flags & 16) !== 0) setup.mixScaleY = input.readFloat();
        if ((flags & 32) !== 0) setup.mixShearY = input.readFloat();
        constraints.push(data);
        break;
      }
      case CONSTRAINT_PATH: {
        const data = new PathConstraintData(name);
        nn = input.readInt(true);
        for (let ii = 0; ii < nn; ii++) data.bones.push(bones[input.readInt(true)]);
        data.slot = skeletonData.slots[input.readInt(true)];
        const flags = input.readByte();
        data.skinRequired = (flags & 1) !== 0;
        data.positionMode = (flags >> 1) & 0b1;
        data.spacingMode = (flags >> 2) & 0b11;
        data.rotateMode = (flags >> 4) & 0b11;
        if ((flags & 128) !== 0) data.offsetRotation = input.readFloat();
        const setup = data.setupPose;
        setup.position = input.readFloat();
        if (data.positionMode === PositionMode.Fixed) setup.position *= scale;
        setup.spacing = input.readFloat();
        if (data.spacingMode === SpacingMode.Length || data.spacingMode === SpacingMode.Fixed) setup.spacing *= scale;
        setup.mixRotate = input.readFloat();
        setup.mixX = input.readFloat();
        setup.mixY = input.readFloat();
        constraints.push(data);
        break;
      }
      case CONSTRAINT_PHYSICS: {
        const data = new PhysicsConstraintData(name);
        data.bone = bones[input.readInt(true)];
        let flags = input.readByte();
        data.skinRequired = (flags & 1) !== 0;
        if ((flags & 2) !== 0) data.x = input.readFloat();
        if ((flags & 4) !== 0) data.y = input.readFloat();
        if ((flags & 8) !== 0) data.rotate = input.readFloat();
        if ((flags & 16) !== 0) {
          let scaleX = input.readFloat();
          if (scaleX < -2) {
            data.scaleYMode = ScaleYMode.Volume;
            scaleX = -2 - scaleX;
          } else if (scaleX < 0) {
            data.scaleYMode = ScaleYMode.Uniform;
            scaleX = -1 - scaleX;
          }
          data.scaleX = scaleX;
        }
        if ((flags & 32) !== 0) data.shearX = input.readFloat();
        data.limit = ((flags & 64) !== 0 ? input.readFloat() : 5000) * scale;
        data.step = 1 / input.readUnsignedByte();
        const setup = data.setupPose;
        setup.inertia = input.readFloat();
        setup.strength = input.readFloat();
        setup.damping = input.readFloat();
        setup.massInverse = (flags & 128) !== 0 ? input.readFloat() : 1;
        setup.wind = input.readFloat();
        setup.gravity = input.readFloat();
        flags = input.readByte();
        if ((flags & 1) !== 0) data.inertiaGlobal = true;
        if ((flags & 2) !== 0) data.strengthGlobal = true;
        if ((flags & 4) !== 0) data.dampingGlobal = true;
        if ((flags & 8) !== 0) data.massGlobal = true;
        if ((flags & 16) !== 0) data.windGlobal = true;
        if ((flags & 32) !== 0) data.gravityGlobal = true;
        if ((flags & 64) !== 0) data.mixGlobal = true;
        setup.mix = (flags & 128) !== 0 ? input.readFloat() : 1;
        constraints.push(data);
        break;
      }
      case CONSTRAINT_SLIDER: {
        const data = new SliderData(name);
        const flags = input.readByte();
        data.skinRequired = (flags & 1) !== 0;
        data.loop = (flags & 2) !== 0;
        data.additive = (flags & 4) !== 0;
        if ((flags & 8) !== 0) {
          const value = input.readFloat();
          if (nonessential && (flags & 64) !== 0) data.max = value;
          else data.setupPose.time = value;
        }
        if ((flags & 16) !== 0) data.setupPose.mix = (flags & 32) !== 0 ? input.readFloat() : 1;
        if ((flags & 64) !== 0) {
          data.local = (flags & 128) !== 0;
          data.bone = bones[input.readInt(true)];
          const offset = input.readFloat();
          let propertyScale = 1;
          switch (input.readByte()) {
            case 0:
              data.property = new FromRotate();
              break;
            case 1: {
              propertyScale = scale;
              data.property = new FromX();
              break;
            }
            case 2: {
              propertyScale = scale;
              data.property = new FromY();
              break;
            }
            case 3:
              data.property = new FromScaleX();
              break;
            case 4:
              data.property = new FromScaleY();
              break;
            case 5:
              data.property = new FromShearY();
              break;
            default:
              continue;
          }
          data.property.offset = offset * propertyScale;
          data.offset = input.readFloat();
          data.scale = input.readFloat() / propertyScale;
        }
        constraints.push(data);
        break;
      }
    }
  }
}
