import type { Skeleton } from '../Skeleton';
import type { Slot } from '../Slot';
import { Utils } from '../Utils';
import type { Event } from './Event';
import { MixFrom } from './MixFrom';
import { Property } from './Property';
import { Timeline } from './Timeline';

/** Changes {@link Skeleton.drawOrder}. */
export class DrawOrderTimeline extends Timeline {
  static readonly propertyID = `${Property.drawOrder}`;
  static propertyIds = [DrawOrderTimeline.propertyID];

  /** The draw order for each frame. See {@link setFrame}. */
  private readonly drawOrders: Array<Array<number> | null>;

  constructor(frameCount: number) {
    super(frameCount, ...DrawOrderTimeline.propertyIds);
    this.drawOrders = new Array<Array<number> | null>(frameCount);
    this.instant = true;
  }

  getFrameCount() {
    return this.frames.length;
  }

  getDrawOrders() {
    return this.drawOrders;
  }

  /** Sets the time in seconds and the draw order for the specified frame.
   * @param drawOrder Ordered {@link Skeleton.slots} indices, or null to use setup pose draw order. */
  setFrame(frame: number, time: number, drawOrder: Array<number> | null) {
    this.frames[frame] = time;
    this.drawOrders[frame] = drawOrder;
  }

  apply(
    skeleton: Skeleton,
    _lastTime: number,
    time: number,
    _events: Array<Event> | null,
    _alpha: number,
    from: MixFrom,
    _add: boolean,
    out: boolean,
    appliedPose: boolean,
  ) {
    const pose = appliedPose ? skeleton.drawOrder.appliedPose : skeleton.drawOrder.pose;
    const setup = skeleton.slots;
    if (out || time < this.frames[0]) {
      if (from !== MixFrom.current) Utils.arrayCopy(setup, 0, pose, 0, setup.length);
      return;
    }

    const order = this.drawOrders[Timeline.search(this.frames, time)];
    if (!order) Utils.arrayCopy(setup, 0, pose, 0, setup.length);
    else {
      for (let i = 0, n = order.length; i < n; i++) pose[i] = setup[order[i]];
    }
  }
}

/** Changes a subset of {@link Skeleton.drawOrder}. */
export class DrawOrderFolderTimeline extends Timeline {
  static readonly propertyID = `${Property.drawOrderFolder}`;

  private readonly slots: number[];
  private readonly inFolder: boolean[];
  private readonly drawOrders: Array<Array<number> | null>;

  /** @param slots {@link Skeleton.slots} indices controlled by this timeline, in setup order.
   * @param slotCount The maximum number of slots in the skeleton. */
  constructor(frameCount: number, slots: number[], slotCount: number) {
    super(frameCount, ...DrawOrderFolderTimeline.propertyIds(slots));
    this.slots = slots;
    this.drawOrders = new Array<Array<number> | null>(frameCount);
    this.inFolder = new Array<boolean>(slotCount).fill(false);
    for (let i = 0, n = slots.length; i < n; i++) this.inFolder[slots[i]] = true;
    this.instant = true;
  }

  private static propertyIds(slots: number[]) {
    const n = slots.length;
    const ids = new Array<string>(n);
    for (let i = 0; i < n; i++) ids[i] = `${DrawOrderFolderTimeline.propertyID}|${slots[i]}`;
    return ids;
  }

  getFrameCount() {
    return this.frames.length;
  }

  /** The {@link Skeleton.slots} indices that this timeline affects, in setup order. */
  getSlots() {
    return this.slots;
  }

  /** The draw order for each frame. See {@link setFrame}. */
  getDrawOrders() {
    return this.drawOrders;
  }

  /** Sets the time and draw order for the specified frame.
   * @param drawOrder Ordered {@link getSlots} indices, or null to use setup pose order. */
  setFrame(frame: number, time: number, drawOrder: Array<number> | null) {
    this.frames[frame] = time;
    this.drawOrders[frame] = drawOrder;
  }

  apply(
    skeleton: Skeleton,
    _lastTime: number,
    time: number,
    _events: Array<Event> | null,
    _alpha: number,
    from: MixFrom,
    _add: boolean,
    out: boolean,
    appliedPose: boolean,
  ) {
    const pose = appliedPose ? skeleton.drawOrder.appliedPose : skeleton.drawOrder.pose;
    const setup = skeleton.slots;
    if (out || time < this.frames[0]) {
      if (from !== MixFrom.current) this.setup(pose, setup);
    } else {
      const order = this.drawOrders[Timeline.search(this.frames, time)];
      if (!order) this.setup(pose, setup);
      else {
        const inFolder = this.inFolder;
        const slots = this.slots;
        for (let i = 0, found = 0, done = slots.length; ; i++) {
          if (inFolder[pose[i].data.index]) {
            pose[i] = setup[slots[order[found]]];
            if (++found === done) break;
          }
        }
      }
    }
  }

  private setup(pose: Slot[], setup: Slot[]) {
    const inFolder = this.inFolder;
    const slots = this.slots;
    for (let i = 0, found = 0, done = slots.length; ; i++) {
      if (inFolder[pose[i].data.index]) {
        pose[i] = setup[slots[found]];
        if (++found === done) break;
      }
    }
  }
}
