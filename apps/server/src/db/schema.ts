// The schema of `data.sqlite`, as migrations. DegenView's layout is kept: document tables of
// ordered `id/position/payload` JSON rows and a keyed `setting` table (`store::Store::create_schema`).
// Ours adds the `revision` every write raises, and relational tables where a query needs columns:
// sessions, alert events and claims, webhook deliveries, the paper book, the portfolio ledger.
import type { Migration } from './migrate.ts';

/**
 * The document tables: one row per document, `position` its place in the list, `payload` the
 * document as JSON without its id and revision, which are columns.
 */
export const DOCUMENT_TABLES = [
  'watchlist',
  'saved_view',
  'script',
  'price_alert',
  'pine_alert_subscription',
  'webhook_endpoint',
  'portfolio',
  'paper_account',
] as const;
export type DocumentTable = (typeof DOCUMENT_TABLES)[number];

const documentTables = DOCUMENT_TABLES.map(
  (table) => `
CREATE TABLE ${table} (
  id TEXT PRIMARY KEY,
  position INTEGER NOT NULL,
  revision INTEGER NOT NULL,
  payload TEXT NOT NULL
) STRICT;`,
).join('\n');

const VERSION_1 = `
${documentTables}

-- Keyed values (DegenView's \`setting\`): the settings document, the watchlist flags, sealed keys,
-- the password hash and single values. \`revision\` is raised by the keyed writes that check one.
CREATE TABLE setting (
  key TEXT PRIMARY KEY,
  revision INTEGER NOT NULL,
  value TEXT NOT NULL
) STRICT;

-- Each market's drawings as one set, keyed by \`source:symbol\`.
CREATE TABLE drawing (
  id TEXT PRIMARY KEY,
  revision INTEGER NOT NULL,
  payload TEXT NOT NULL
) STRICT;

-- Signed-in browsers, found by the SHA-256 of their token.
CREATE TABLE session (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  id TEXT NOT NULL UNIQUE,
  token_hash TEXT NOT NULL UNIQUE,
  created_at INTEGER NOT NULL,
  last_seen_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  user_agent TEXT,
  address TEXT
) STRICT;
CREATE INDEX session_expiry ON session (expires_at);

-- What alerts did, newest first by \`at\` then \`seq\` (DegenView's \`alert_event\`).
CREATE TABLE alert_event (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  id TEXT NOT NULL UNIQUE,
  kind TEXT NOT NULL,
  alert_id TEXT NOT NULL,
  at INTEGER NOT NULL,
  payload TEXT NOT NULL
) STRICT;
CREATE INDEX alert_event_newest ON alert_event (at, seq);
CREATE INDEX alert_event_of_alert ON alert_event (kind, alert_id, at, seq);

-- One firing per key, ever (DegenView's \`pine_alert_event\` claims); clearing the history keeps them.
CREATE TABLE alert_claim (
  dedupe_key TEXT PRIMARY KEY,
  alert_id TEXT NOT NULL,
  at INTEGER NOT NULL
) STRICT;

-- Delivery attempts (DegenView's \`webhook_delivery\`): one trigger reaches one endpoint once. No
-- URL, payload or response body is stored.
CREATE TABLE webhook_delivery (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  id TEXT NOT NULL UNIQUE,
  endpoint_id TEXT NOT NULL,
  source TEXT NOT NULL,
  event_id TEXT,
  at INTEGER NOT NULL,
  state TEXT NOT NULL,
  status_code INTEGER,
  duration_ms INTEGER,
  error TEXT,
  UNIQUE (source, event_id, endpoint_id)
) STRICT;
CREATE INDEX webhook_delivery_newest ON webhook_delivery (at, seq);
CREATE INDEX webhook_delivery_of_endpoint ON webhook_delivery (endpoint_id, at, seq);

-- Web Push devices in the order they were first registered.
CREATE TABLE push_device (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  id TEXT NOT NULL UNIQUE,
  endpoint TEXT NOT NULL UNIQUE,
  payload TEXT NOT NULL
) STRICT;

-- What a paper account holds (DegenView's \`paper_order\`, \`paper_fill\`, \`paper_position\` and
-- \`paper_closed_trade\`), deleted with it. \`open\` marks an order that is not finished.
CREATE TABLE paper_order (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  account_id TEXT NOT NULL REFERENCES paper_account (id) ON DELETE CASCADE,
  id TEXT NOT NULL,
  at INTEGER NOT NULL,
  open INTEGER NOT NULL,
  payload TEXT NOT NULL,
  UNIQUE (account_id, id)
) STRICT;
CREATE INDEX paper_order_open ON paper_order (account_id, open);
CREATE INDEX paper_order_newest ON paper_order (account_id, at, seq);
CREATE TABLE paper_fill (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  account_id TEXT NOT NULL REFERENCES paper_account (id) ON DELETE CASCADE,
  at INTEGER NOT NULL,
  payload TEXT NOT NULL
) STRICT;
CREATE INDEX paper_fill_newest ON paper_fill (account_id, at, seq);
CREATE TABLE paper_trade (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  account_id TEXT NOT NULL REFERENCES paper_account (id) ON DELETE CASCADE,
  at INTEGER NOT NULL,
  payload TEXT NOT NULL
) STRICT;
CREATE INDEX paper_trade_newest ON paper_trade (account_id, at, seq);
CREATE TABLE paper_position (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  account_id TEXT NOT NULL REFERENCES paper_account (id) ON DELETE CASCADE,
  payload TEXT NOT NULL
) STRICT;
CREATE INDEX paper_position_of_account ON paper_position (account_id);

-- A portfolio's ledger, by time then entry (DegenView's \`portfolio_transaction\`), its daily value
-- points (\`portfolio_snapshot\`) and from when they are to be rebuilt (\`invalidated_after\`).
CREATE TABLE portfolio_transaction (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  id TEXT NOT NULL UNIQUE,
  portfolio_id TEXT NOT NULL REFERENCES portfolio (id) ON DELETE CASCADE,
  time INTEGER NOT NULL,
  revision INTEGER NOT NULL,
  payload TEXT NOT NULL
) STRICT;
CREATE INDEX portfolio_transaction_ledger ON portfolio_transaction (portfolio_id, time, seq);
CREATE TABLE portfolio_snapshot (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  portfolio_id TEXT NOT NULL REFERENCES portfolio (id) ON DELETE CASCADE,
  time INTEGER NOT NULL,
  payload TEXT NOT NULL
) STRICT;
CREATE INDEX portfolio_snapshot_history ON portfolio_snapshot (portfolio_id, time);
CREATE TABLE portfolio_history (
  portfolio_id TEXT PRIMARY KEY REFERENCES portfolio (id) ON DELETE CASCADE,
  stale_from INTEGER
) STRICT;
`;

/** Every schema version of `data.sqlite`, oldest first. */
export const DATA_MIGRATIONS: readonly Migration[] = [
  { version: 1, up: (database) => database.exec(VERSION_1) },
];
