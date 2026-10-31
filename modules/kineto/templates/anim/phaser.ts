// Copied by the kineto skill (`kineto ship`). Edit the skill's templates/anim/, not this file.
import Phaser from 'phaser';
import { registerKineto } from '../kineto/phaser';
import { CHARACTERS, type CharacterName } from './characters';

export const kineto = registerKineto(Phaser);

/** Call in preload(); then kineto.add(this, x, y, name) in create(). */
export function preloadCharacter(scene: Phaser.Scene, name: CharacterName) {
  kineto.preload(scene, name, `${import.meta.env.BASE_URL}${CHARACTERS[name].url}`, CHARACTERS[name].file);
}
