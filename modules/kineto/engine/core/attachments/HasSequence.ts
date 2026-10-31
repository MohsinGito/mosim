import type { Color } from '../Color';
import type { Sequence } from './Sequence';

export interface HasSequence {
  path?: string;
  color: Color;

  updateSequence(): void;

  sequence: Sequence;
}
