/** Controls whether `alpha` and `add` mix from current or setup pose values and what happens before the first key. */
export enum MixFrom {
  /** Alpha mixes from the current pose. Before the first key, no change is made. */
  current = 0,
  /** Alpha mixes from the setup pose. Before the first key, the setup pose is used. */
  setup = 1,
  /** Alpha mixes from the current pose. Before the first key, alpha mixes from the current pose to the setup pose. */
  first = 2,
}
