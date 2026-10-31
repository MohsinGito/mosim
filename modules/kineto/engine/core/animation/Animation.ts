import type { Skeleton } from '../Skeleton';
import { Color } from '../Color';
import { StringSet } from '../Utils';
import type { Event } from './Event';
import type { MixFrom } from './MixFrom';
import { isBoneTimeline, type Timeline } from './Timeline';

/** Stores a list of timelines to animate a skeleton's pose over time. */
export class Animation {
  /** The animation's name, unique across all animations in the skeleton. */
  readonly name: string;
  timelines: Array<Timeline> = [];
  readonly timelineIds: StringSet;
  /** {@link Skeleton.bones} indices that this animation's timelines modify. */
  readonly bones: Array<number>;
  /** The color of the animation as it was in the editor, or a default color if nonessential data was not exported. */
  readonly color = new Color(1, 1, 1, 1);
  /** The duration of the animation in seconds, which is usually the highest time of all frames in the timelines. */
  duration: number;

  constructor(name: string, timelines: Array<Timeline>, duration: number) {
    if (!name) throw new Error('name cannot be null.');
    this.name = name;
    this.duration = duration;
    this.timelineIds = new StringSet();
    this.bones = [];
    this.setTimelines(timelines);
  }

  setTimelines(timelines: Array<Timeline>) {
    if (!timelines) throw new Error('timelines cannot be null.');
    this.timelines = timelines;
    this.timelineIds.clear();
    this.bones.length = 0;
    const boneSet = new Set<number>();
    for (let i = 0, n = timelines.length; i < n; i++) {
      const timeline = timelines[i];
      this.timelineIds.addAll(timeline.propertyIds);
      if (isBoneTimeline(timeline) && !boneSet.has(timeline.boneIndex)) {
        boneSet.add(timeline.boneIndex);
        this.bones.push(timeline.boneIndex);
      }
    }
  }

  /** Returns true if this animation contains a timeline with any of the specified property IDs. */
  hasTimeline(ids: string[]): boolean {
    for (let i = 0; i < ids.length; i++) if (this.timelineIds.contains(ids[i])) return true;
    return false;
  }

  /** Applies the animation's timelines to the specified skeleton.
   * @param lastTime The last time in seconds this animation was applied. Pass -1 the first time to trigger frame 0.
   * @param loop True if `time` beyond the {@link duration} repeats the animation, else the last frame is used.
   * @param events Fired events are added here. May be null.
   * @param alpha 0 applies setup or current values (depending on `from`), 1 uses timeline values.
   * @param add If true, for timelines that support it, their values are added to the setup or current values.
   * @param out True when the animation is mixing out, else it is mixing in.
   * @param appliedPose True to modify {@link Posed.appliedPose}, else {@link Posed.pose} is modified. */
  apply(
    skeleton: Skeleton,
    lastTime: number,
    time: number,
    loop: boolean,
    events: Array<Event> | null,
    alpha: number,
    from: MixFrom,
    add: boolean,
    out: boolean,
    appliedPose: boolean,
  ) {
    if (!skeleton) throw new Error('skeleton cannot be null.');

    if (loop && this.duration !== 0) {
      time %= this.duration;
      if (lastTime > 0) lastTime %= this.duration;
    }

    const timelines = this.timelines;
    for (let i = 0, n = timelines.length; i < n; i++)
      timelines[i].apply(skeleton, lastTime, time, events, alpha, from, add, out, appliedPose);
  }
}
