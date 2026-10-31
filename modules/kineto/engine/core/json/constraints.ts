import { ScaleYMode } from '../ConstraintData';
import { IkConstraintData } from '../IkConstraintData';
import { PathConstraintData, PositionMode, RotateMode, SpacingMode } from '../PathConstraintData';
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
import { Utils } from '../Utils';
import { getValue } from './timelines';

export function readJsonConstraints(root: any, skeletonData: SkeletonData, scale: number) {
  if (root.constraints) {
    for (const constraintMap of root.constraints) {
      const name = constraintMap.name;
      const skinRequired = getValue(constraintMap, 'skin', false);
      switch (getValue(constraintMap, 'type', false)) {
        case 'ik': {
          const data = new IkConstraintData(name);
          data.skinRequired = skinRequired;

          for (let ii = 0; ii < constraintMap.bones.length; ii++) {
            const bone = skeletonData.findBone(constraintMap.bones[ii]);
            if (!bone) throw new Error(`Couldn't find bone ${constraintMap.bones[ii]} for IK constraint ${name}.`);
            data.bones.push(bone);
          }

          const targetName = constraintMap.target;
          const target = skeletonData.findBone(targetName);
          if (!target) throw new Error(`Couldn't find target bone ${targetName} for IK constraint ${name}.`);
          data.target = target;

          const scaleY = getValue(constraintMap, 'scaleY', null);
          if (scaleY != null) data.scaleYMode = Utils.enumValue(ScaleYMode, scaleY);

          const setup = data.setupPose;
          setup.mix = getValue(constraintMap, 'mix', 1);
          setup.softness = getValue(constraintMap, 'softness', 0) * scale;
          setup.bendDirection = getValue(constraintMap, 'bendPositive', true) ? 1 : -1;
          setup.compress = getValue(constraintMap, 'compress', false);
          setup.stretch = getValue(constraintMap, 'stretch', false);

          skeletonData.constraints.push(data);
          break;
        }
        case 'transform': {
          const data = new TransformConstraintData(name);
          data.skinRequired = skinRequired;

          for (let ii = 0; ii < constraintMap.bones.length; ii++) {
            const boneName = constraintMap.bones[ii];
            const bone = skeletonData.findBone(boneName);
            if (!bone)
              throw new Error(`Couldn't find bone ${boneName} for transform constraint ${constraintMap.name}.`);
            data.bones.push(bone);
          }

          const sourceName: string = constraintMap.source;
          const source = skeletonData.findBone(sourceName);
          if (!source)
            throw new Error(`Couldn't find source bone ${sourceName} for transform constraint ${constraintMap.name}.`);
          data.source = source;

          data.localSource = getValue(constraintMap, 'localSource', false);
          data.localTarget = getValue(constraintMap, 'localTarget', false);
          data.additive = getValue(constraintMap, 'additive', false);
          data.clamp = getValue(constraintMap, 'clamp', false);

          let rotate = false,
            x = false,
            y = false,
            scaleX = false,
            scaleY = false,
            shearY = false;
          const fromEntries = Object.entries(getValue(constraintMap, 'properties', {})) as [string, object][];
          for (const [name, fromEntry] of fromEntries) {
            const from = fromProperty(name);
            const fromScale = getPropertyScale(name, scale);
            from.offset = getValue(fromEntry, 'offset', 0) * fromScale;
            const toEntries = Object.entries(getValue(fromEntry, 'to', {})) as [string, object][];
            for (const [name, toEntry] of toEntries) {
              let toScale = 1;
              let to: ToProperty;
              switch (name) {
                case 'rotate': {
                  rotate = true;
                  to = new ToRotate();
                  break;
                }
                case 'x': {
                  x = true;
                  to = new ToX();
                  toScale = scale;
                  break;
                }
                case 'y': {
                  y = true;
                  to = new ToY();
                  toScale = scale;
                  break;
                }
                case 'scaleX': {
                  scaleX = true;
                  to = new ToScaleX();
                  break;
                }
                case 'scaleY': {
                  scaleY = true;
                  to = new ToScaleY();
                  break;
                }
                case 'shearY': {
                  shearY = true;
                  to = new ToShearY();
                  break;
                }
                default:
                  throw new Error(`Invalid transform constraint to property: ${name}`);
              }
              to.offset = getValue(toEntry, 'offset', 0) * toScale;
              to.max = getValue(toEntry, 'max', 1) * toScale;
              to.scale = (getValue(toEntry, 'scale', 1) * toScale) / fromScale;
              from.to.push(to);
            }
            if (from.to.length > 0) data.properties.push(from);
          }

          data.offsets[TransformConstraintData.ROTATION] = getValue(constraintMap, 'rotation', 0);
          data.offsets[TransformConstraintData.X] = getValue(constraintMap, 'x', 0) * scale;
          data.offsets[TransformConstraintData.Y] = getValue(constraintMap, 'y', 0) * scale;
          data.offsets[TransformConstraintData.SCALEX] = getValue(constraintMap, 'scaleX', 0);
          data.offsets[TransformConstraintData.SCALEY] = getValue(constraintMap, 'scaleY', 0);
          data.offsets[TransformConstraintData.SHEARY] = getValue(constraintMap, 'shearY', 0);

          const setup = data.setupPose;
          if (rotate) setup.mixRotate = getValue(constraintMap, 'mixRotate', 1);
          if (x) setup.mixX = getValue(constraintMap, 'mixX', 1);
          if (y) setup.mixY = getValue(constraintMap, 'mixY', setup.mixX);
          if (scaleX) setup.mixScaleX = getValue(constraintMap, 'mixScaleX', 1);
          if (scaleY) setup.mixScaleY = getValue(constraintMap, 'mixScaleY', setup.mixScaleX);
          if (shearY) setup.mixShearY = getValue(constraintMap, 'mixShearY', 1);

          skeletonData.constraints.push(data);
          break;
        }
        case 'path': {
          const data = new PathConstraintData(name);
          data.skinRequired = skinRequired;

          for (let ii = 0; ii < constraintMap.bones.length; ii++) {
            const boneName = constraintMap.bones[ii];
            const bone = skeletonData.findBone(boneName);
            if (!bone) throw new Error(`Couldn't find bone ${boneName} for path constraint ${constraintMap.name}.`);
            data.bones.push(bone);
          }

          const slotName: string = constraintMap.slot;
          const slot = skeletonData.findSlot(slotName);
          if (!slot) throw new Error(`Couldn't find slot ${slotName} for path constraint ${constraintMap.name}.`);
          data.slot = slot;

          data.positionMode = Utils.enumValue(PositionMode, getValue(constraintMap, 'positionMode', 'Percent'));
          data.spacingMode = Utils.enumValue(SpacingMode, getValue(constraintMap, 'spacingMode', 'Length'));
          data.rotateMode = Utils.enumValue(RotateMode, getValue(constraintMap, 'rotateMode', 'Tangent'));
          data.offsetRotation = getValue(constraintMap, 'rotation', 0);
          const setup = data.setupPose;
          setup.position = getValue(constraintMap, 'position', 0);
          if (data.positionMode === PositionMode.Fixed) setup.position *= scale;
          setup.spacing = getValue(constraintMap, 'spacing', 0);
          if (data.spacingMode === SpacingMode.Length || data.spacingMode === SpacingMode.Fixed) setup.spacing *= scale;
          setup.mixRotate = getValue(constraintMap, 'mixRotate', 1);
          setup.mixX = getValue(constraintMap, 'mixX', 1);
          setup.mixY = getValue(constraintMap, 'mixY', setup.mixX);

          skeletonData.constraints.push(data);
          break;
        }
        case 'physics': {
          const data = new PhysicsConstraintData(name);
          data.skinRequired = skinRequired;

          const boneName: string = constraintMap.bone;
          const bone = skeletonData.findBone(boneName);
          if (bone == null) throw new Error(`Physics bone not found: ${boneName}`);
          data.bone = bone;

          data.x = getValue(constraintMap, 'x', 0);
          data.y = getValue(constraintMap, 'y', 0);
          data.rotate = getValue(constraintMap, 'rotate', 0);
          data.scaleX = getValue(constraintMap, 'scaleX', 0);

          const scaleY = getValue(constraintMap, 'scaleY', null);
          if (scaleY != null) data.scaleYMode = Utils.enumValue(ScaleYMode, scaleY);

          data.shearX = getValue(constraintMap, 'shearX', 0);
          data.limit = getValue(constraintMap, 'limit', 5000) * scale;
          data.step = 1 / getValue(constraintMap, 'fps', 60);
          const setup = data.setupPose;
          setup.inertia = getValue(constraintMap, 'inertia', 0.5);
          setup.strength = getValue(constraintMap, 'strength', 100);
          setup.damping = getValue(constraintMap, 'damping', 0.85);
          setup.massInverse = 1 / getValue(constraintMap, 'mass', 1);
          setup.wind = getValue(constraintMap, 'wind', 0);
          setup.gravity = getValue(constraintMap, 'gravity', 0);
          setup.mix = getValue(constraintMap, 'mix', 1);
          data.inertiaGlobal = getValue(constraintMap, 'inertiaGlobal', false);
          data.strengthGlobal = getValue(constraintMap, 'strengthGlobal', false);
          data.dampingGlobal = getValue(constraintMap, 'dampingGlobal', false);
          data.massGlobal = getValue(constraintMap, 'massGlobal', false);
          data.windGlobal = getValue(constraintMap, 'windGlobal', false);
          data.gravityGlobal = getValue(constraintMap, 'gravityGlobal', false);
          data.mixGlobal = getValue(constraintMap, 'mixGlobal', false);

          skeletonData.constraints.push(data);
          break;
        }
        case 'slider': {
          const data = new SliderData(name);
          data.skinRequired = skinRequired;

          data.additive = getValue(constraintMap, 'additive', false);
          data.loop = getValue(constraintMap, 'loop', false);
          data.setupPose.mix = getValue(constraintMap, 'mix', 1);

          const boneName: string = constraintMap.bone;
          if (boneName) {
            data.bone = skeletonData.findBone(boneName);
            if (!data.bone) throw new Error(`Slider bone not found: ${boneName}`);
            const property = constraintMap.property;
            data.property = fromProperty(property);
            const propertyScale = getPropertyScale(property, scale);
            data.property.offset = getValue(constraintMap, 'from', 0) * propertyScale;
            data.offset = getValue(constraintMap, 'to', 0);
            data.scale = getValue(constraintMap, 'scale', 1) / propertyScale;
            data.max = getValue(constraintMap, 'max', 0);
            data.local = getValue(constraintMap, 'local', false);
          } else data.setupPose.time = getValue(constraintMap, 'time', 0);

          skeletonData.constraints.push(data);
          break;
        }
      }
    }
  }
}

function fromProperty(type: string): FromProperty {
  let from: FromProperty;
  switch (type) {
    case 'rotate':
      from = new FromRotate();
      break;
    case 'x':
      from = new FromX();
      break;
    case 'y':
      from = new FromY();
      break;
    case 'scaleX':
      from = new FromScaleX();
      break;
    case 'scaleY':
      from = new FromScaleY();
      break;
    case 'shearY':
      from = new FromShearY();
      break;
    default:
      throw new Error(`Invalid transform constraint from property: ${type}`);
  }
  return from;
}

function getPropertyScale(type: string, scale: number) {
  switch (type) {
    case 'x':
    case 'y':
      return scale;
    default:
      return 1;
  }
}
