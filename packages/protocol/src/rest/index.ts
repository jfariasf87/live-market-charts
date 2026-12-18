// Every REST route, grouped by domain, and the conventions they share. The server registers
// `API_ROUTES` and the web client calls through it, so no route is declared twice.
import { routes as alert } from '../alert/index.ts';
import { routes as auth } from '../auth/index.ts';
import { routes as drawing } from '../drawing/index.ts';
import { routes as layout } from '../layout/index.ts';
import { routes as market } from '../market/index.ts';
import { routes as paper } from '../paper/index.ts';
import { routes as pine } from '../pine/index.ts';
import { routes as portfolio } from '../portfolio/index.ts';
import { routes as push } from '../push/index.ts';
import { routes as settings } from '../settings/index.ts';
import { routes as watchlist } from '../watchlist/index.ts';
import { routes as webhook } from '../webhook/index.ts';

export {
  Cursor,
  DEFAULT_PAGE_SIZE,
  IdParams,
  MAX_PAGE_SIZE,
  MAX_SECRET_CHARS,
  PageQuery,
  pageOf,
  QueryEpochMs,
  queryInt,
  RevisionField,
  RevisionQuery,
  SecretState,
  SecretValue,
  SecretWrite,
  TextFile,
} from './conventions.ts';

/**
 * Every route under `/api`, by domain: `API_ROUTES.watchlist.addEntry`. `pine` holds the script
 * library (`/scripts`), `layout` the saved layouts and `drawing` each market's drawings.
 */
export const API_ROUTES = {
  auth,
  settings,
  market,
  layout,
  drawing,
  pine,
  watchlist,
  alert,
  webhook,
  push,
  paper,
  portfolio,
} as const;
