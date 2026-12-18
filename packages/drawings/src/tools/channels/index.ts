// @md/drawings/tools/channels: the v1 channel and pitchfork tools (parallel channel, and the
// Original, Schiff, Modified Schiff and Inside pitchforks).
import type { ToolSpec } from '../../api/index.ts';
import { PARALLEL_CHANNEL } from './parallel-channel.ts';
import {
  INSIDE_PITCHFORK,
  MODIFIED_SCHIFF_PITCHFORK,
  PITCHFORK,
  SCHIFF_PITCHFORK,
} from './pitchfork.ts';

/** The five channel and pitchfork tool specs, in `V1_DRAWING_TOOL_IDS` order. */
export const CHANNEL_TOOL_SPECS: readonly ToolSpec[] = [
  PARALLEL_CHANNEL,
  PITCHFORK,
  SCHIFF_PITCHFORK,
  MODIFIED_SCHIFF_PITCHFORK,
  INSIDE_PITCHFORK,
];

export { PARALLEL_CHANNEL, type ParallelChannelGeometry } from './parallel-channel.ts';
export {
  INSIDE_PITCHFORK,
  MODIFIED_SCHIFF_PITCHFORK,
  PITCHFORK,
  type PitchforkGeometry,
  SCHIFF_PITCHFORK,
} from './pitchfork.ts';
