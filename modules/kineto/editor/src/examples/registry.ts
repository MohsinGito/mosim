import { ember, gloop, mothra, ronin, zephyr } from './cast';
import { controllingAnimation, skeletonOnScreen } from './getting-started-1';
import { controllingContinued } from './getting-started-3';
import { objectOriented } from './getting-started-4';
import { platformer } from './getting-started-5';
import { uiPanel } from './getting-started-6';
import { groundConstraint } from './more-ground';
import { animationAsValue, blendModes, clipping, flying, freeze, pathConstraints, effectEvents } from './more-misc';
import { physicsScarf, physicsSerpent, physicsTail, physicsWings } from './more-physics';
import { aim, eyes } from './more-pointer';
import { mixAndMatch, skinsAndAttachments } from './more-skins';
import { animationTester, stagger, fixedTimestep } from './more-tracks';
import type { Example } from './types';

/** Every example, in drawer order. */
export const EXAMPLES: Example[] = [
  ronin, ember, mothra, gloop, zephyr,
  skeletonOnScreen, controllingAnimation, controllingContinued, objectOriented, platformer, uiPanel,
  animationTester, blendModes, stagger, freeze, skinsAndAttachments, mixAndMatch,
  physicsScarf, physicsTail, physicsWings, physicsSerpent,
  animationAsValue, eyes, groundConstraint, aim, clipping, pathConstraints, flying, effectEvents, fixedTimestep,
];

export const findExample = (id: string | null) => EXAMPLES.find((e) => e.id === id) ?? null;
