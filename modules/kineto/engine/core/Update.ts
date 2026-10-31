import type { Physics } from './Physics';
import type { Skeleton } from './Skeleton';

export interface Update {
  update(skeleton: Skeleton, physics: Physics): void;
}
