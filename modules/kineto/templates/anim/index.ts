// Copied by the kineto skill (`kineto ship`). Edit the skill's templates/anim/, not this file.
import { Actor, loadCharacter } from '../kineto/load';
import { CHARACTERS, type AnimationOf, type CharacterName } from './characters';

/** A shipped character from public/assets/anim/<name>/, with typed animation names. */
export async function loadActor<C extends CharacterName>(name: C): Promise<Actor<AnimationOf<C>>> {
  return new Actor<AnimationOf<C>>(await loadCharacter(`${import.meta.env.BASE_URL}${CHARACTERS[name].url}`, name, CHARACTERS[name].file));
}

export { Actor, CHARACTERS, type AnimationOf, type CharacterName };
