// What the page says of a compared market: how the chart draws it (its legend entry) and how its
// data is (its feed's state), in one short note, with the feed's own retry when one helps. The
// chart alone cannot tell a market whose history failed, or has none, from one still loading
// (all hold no bars), nor a price that stopped being live from a live one.
import type { OverlayLegendEntry } from '@md/chart/api';
import type { Messages } from '../../i18n/index.ts';
import { type FeedState, NOTICE_KINDS, type NoticeKind } from '../chart/feed.ts';

/** What a compared market's retry tries again: its history, or what one of its notices is about. */
export type CompareRetry = 'history' | NoticeKind;

/** One compared market as the page shows it. */
export interface CompareStatus {
  readonly entry: OverlayLegendEntry;
  /** Its feed's state; `null` while no feed runs for it (hidden, or the chart's own market). */
  readonly feed: FeedState | null;
  /** Tries again what `what` names, through the market's feed. */
  readonly retry: (what: CompareRetry) => void;
}

/** The note beside a compared market's name. */
export interface CompareNote {
  readonly text: string;
  /** The reason in the server's or the client's words, for a tooltip; `null` with none. */
  readonly detail: string | null;
  /** What a retry would try again; `null` when none helps. */
  readonly retry: CompareRetry | null;
  /** The last price is kept, but it is not live any more. */
  readonly stale: boolean;
}

function note(text: string, rest: Partial<Omit<CompareNote, 'text'>> = {}): CompareNote {
  return { text, detail: null, retry: null, stale: false, ...rest };
}

/**
 * The note for `status`, or `null` when the market is drawn and live (or hidden, which its
 * button says). Why it is not drawn comes first, then what went wrong with its data, then what
 * keeps it off the bars in view.
 */
export function compareNote(status: CompareStatus | undefined, m: Messages): CompareNote | null {
  if (status === undefined) return null;
  const words = m.layout.compare.legend;
  const { entry, feed } = status;
  switch (entry.state) {
    case 'hidden':
      return null;
    case 'blocked':
      return note(words.blocked);
    case 'unsupported':
      return note(words.unsupported);
    default:
      break;
  }
  if (feed?.phase === 'failed') {
    return note(words.failed, { detail: feed.problem?.message ?? null, retry: 'history' });
  }
  if (feed?.phase === 'empty') return note(words.empty);
  for (const kind of NOTICE_KINDS) {
    const notice = feed?.notices.find((each) => each.kind === kind);
    if (notice === undefined) continue;
    const text = kind === 'live' ? words.stale : kind === 'gap' ? words.gap : words.older;
    return note(text, { detail: notice.message, retry: kind, stale: kind === 'live' });
  }
  switch (entry.state) {
    case 'waiting':
      return note(words.waiting);
    case 'no_overlap':
      return note(words.no_overlap);
    case 'no_baseline':
      return note(words.no_baseline);
    default:
      return null;
  }
}
