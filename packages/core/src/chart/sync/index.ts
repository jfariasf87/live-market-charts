// Ported from DegenView src/model/chart/sync/mod.rs (GPL-3.0-only).
// @md/core/chart/sync: linked-chart time axis, horizontal change detection, follow maths, and the
// per-layout sync hub.
export {
  type Delivery,
  decodeTimeSync,
  type Followed,
  follow,
  type HorizontalChange,
  horizontalChangeBetween,
  isLinked,
  type SyncEvent,
  SyncHub,
  TimeAxis,
  type TimeRange,
  UNLINKED_TIME_SYNC,
  type Zoom,
  type ZoomFollow,
} from './sync.ts';
