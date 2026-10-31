import type { ArrayLike } from './Utils';

export class Pool<T> {
  private items = [] as T[];
  private instantiator: () => T;

  constructor(instantiator: () => T) {
    this.instantiator = instantiator;
  }

  obtain() {
    return this.items.length > 0 ? this.items.pop()! : this.instantiator();
  }

  free(item: T) {
    (item as any).reset?.();
    this.items.push(item);
  }

  freeAll(items: ArrayLike<T>) {
    for (let i = 0; i < items.length; i++) this.free(items[i]);
  }

  clear() {
    this.items.length = 0;
  }
}
