import { CURRENT, FIRST, HOLD, SETUP } from './MixModes';
import { DrawOrderFolderTimeline, DrawOrderTimeline } from './DrawOrderTimeline';
import type { Timeline } from './Timeline';
import type { TrackEntry } from './TrackEntry';

/** Computes each timeline's mix mode for the entry: where it mixes from and whether it holds for a later entry. */
export function computeHold(propertyIds: Map<string, TrackEntry>, entry: TrackEntry, track: TrackEntry) {
  const timelines = entry.animation!.timelines;
  const timelinesCount = timelines.length;
  const timelineMode = entry.timelineMode;
  timelineMode.length = timelinesCount;
  const timelineHoldMix = entry.timelineHoldMix;
  timelineHoldMix.length = timelinesCount;
  timelineHoldMix.fill(null);
  const add = entry.additive;
  const to = entry.mixingTo;

  for (let i = 0; i < timelinesCount; i++) {
    const timeline = timelines[i];
    const ids = timeline.propertyIds;
    const from = holdFrom(propertyIds, track, timeline, ids);
    if (add && timeline.additive) {
      timelineMode[i] = from;
      continue;
    }

    // Hold if the next entry will overwrite this property.
    if (to == null || timeline.instant || (to.additive && timeline.additive) || !to.animation!.hasTimeline(ids))
      timelineMode[i] = from;
    else {
      timelineMode[i] = from | HOLD;
      // Find next entry that doesn't overwrite this property. Its mix fades out the hold, instead of it ending
      // abruptly.
      for (let next = to.mixingTo; next != null; next = next.mixingTo) {
        if ((next.additive && timeline.additive) || !next.animation!.hasTimeline(ids)) {
          timelineHoldMix[i] = next;
          break;
        }
      }
    }
  }
}

function holdFrom(propertyIds: Map<string, TrackEntry>, track: TrackEntry, timeline: Timeline, ids: string[]) {
  let from = SETUP;
  for (let i = 0, n = ids.length; i < n; i++) {
    const owner = propertyIds.get(ids[i]);
    if (owner === undefined) propertyIds.set(ids[i], track);
    else {
      if (owner !== track) {
        while (++i < n) if (!propertyIds.has(ids[i])) propertyIds.set(ids[i], track);
        return CURRENT;
      }
      from = FIRST;
    }
  }
  if (timeline instanceof DrawOrderFolderTimeline) {
    const first = propertyIds.get(DrawOrderTimeline.propertyID);
    if (first !== undefined) return first !== track ? CURRENT : FIRST;
  }
  return from;
}
