// Ported from DegenView src/model/paper/integrity.rs (GPL-3.0-only).
// Consistency checks over a paper-trading snapshot.
//
// Decoding proves each row has the right shape; it does not prove the rows agree with each other.
// Snapshots cross versions and devices as JSON, and one dangling reference or duplicate id would
// skew every later fill and margin figure, so the host runs these after a load and before every
// save. They are structural only: whether the cash balance equals the ledger is not checked,
// because an older or imported account may legitimately differ and refusing to open it would cost
// the user the account.

import type { EntityId } from '@md/protocol/base';
import {
  instrumentKey,
  type PaperAccount,
  type PaperEngineState,
  type PaperInstrument,
} from '../types/index.ts';

/** Issues past this many add nothing a person can act on (`MAX_ISSUES`). */
export const MAX_INTEGRITY_ISSUES = 12;

function duplicates(what: string, ids: Iterable<EntityId>, note: (issue: string) => void): void {
  const seen = new Set<EntityId>();
  for (const id of ids) {
    if (seen.has(id)) {
      note(`duplicate ${what} id ${id}`);
    } else {
      seen.add(id);
    }
  }
}

function accountIssues(account: PaperAccount, note: (issue: string) => void): void {
  const balances = [account.initialBalance, account.cashBalance, account.realizedPnl];
  if (!balances.every((value) => Number.isFinite(value))) {
    note(`account ${account.id} has a non-finite balance`);
  }
  const { settings } = account;
  const { leverage } = settings;
  const leverages = [
    leverage.stocks,
    leverage.crypto,
    leverage.forex,
    leverage.futures,
    leverage.prediction,
  ];
  if (!leverages.every((value) => Number.isFinite(value) && value > 0)) {
    note(`account ${account.id} has an invalid leverage`);
  }
  if (!Number.isFinite(settings.slippageTicks) || settings.slippageTicks < 0) {
    note(`account ${account.id} has an invalid slippage`);
  }
  const fee = settings.commission.kind === 'none' ? 0 : settings.commission.value;
  if (!Number.isFinite(fee) || fee < 0) {
    note(`account ${account.id} has an invalid commission`);
  }
}

function instrumentIssues(
  instrument: PaperInstrument,
  owner: string,
  note: (issue: string) => void,
): void {
  const steps = [instrument.tickSize, instrument.minimumQuantity, instrument.quantityIncrement];
  const scales = [instrument.contractMultiplier, instrument.pointValue];
  if (
    !steps.every((value) => Number.isFinite(value) && value >= 0) ||
    !scales.every((value) => Number.isFinite(value) && value > 0)
  ) {
    note(`${owner} has an invalid instrument (${instrumentKey(instrument.market)})`);
  }
}

/** What is wrong with the snapshot, one line each; empty when it is sound (`integrity_issues`). */
export function integrityIssues(state: PaperEngineState): string[] {
  const issues: string[] = [];
  const note = (issue: string): void => {
    if (issues.length < MAX_INTEGRITY_ISSUES) {
      issues.push(issue);
    }
  };

  const accounts = new Set<EntityId>(state.accounts.map((account) => account.id));
  const orderIds = new Set<EntityId>(state.orders.map((order) => order.id));
  duplicates(
    'account',
    state.accounts.map((account) => account.id),
    note,
  );
  duplicates(
    'order',
    state.orders.map((order) => order.id),
    note,
  );
  duplicates(
    'fill',
    state.fills.map((fill) => fill.id),
    note,
  );
  duplicates(
    'order event',
    state.orderEvents.map((event) => event.id),
    note,
  );
  duplicates(
    'closed trade',
    state.closedTrades.map((trade) => trade.id),
    note,
  );
  duplicates(
    'journal entry',
    state.journal.map((entry) => entry.id),
    note,
  );

  for (const account of state.accounts) {
    accountIssues(account, note);
  }

  for (const order of state.orders) {
    if (!accounts.has(order.accountId)) {
      note(`order ${order.id} belongs to missing account ${order.accountId}`);
    }
    if (order.parentOrderId !== undefined && !orderIds.has(order.parentOrderId)) {
      note(`order ${order.id} has a missing parent ${order.parentOrderId}`);
    }
    const quantities = [order.quantity, order.filledQuantity];
    if (!quantities.every((q) => Number.isFinite(q) && q >= 0)) {
      note(`order ${order.id} has an invalid quantity`);
    } else if (order.filledQuantity > order.quantity + 1e-9) {
      note(
        `order ${order.id} is filled beyond its quantity (${order.filledQuantity} of ${order.quantity})`,
      );
    }
    const prices = [order.limitPrice, order.stopPrice, order.averageFillPrice];
    if (prices.some((p) => p !== undefined && (!Number.isFinite(p) || p <= 0))) {
      note(`order ${order.id} has an invalid price`);
    }
    if (!Number.isFinite(order.reservedMargin) || order.reservedMargin < 0) {
      note(`order ${order.id} has an invalid reserved margin`);
    }
    instrumentIssues(order.instrument, `order ${order.id}`, note);
  }

  for (const fill of state.fills) {
    if (!accounts.has(fill.accountId)) {
      note(`fill ${fill.id} belongs to missing account`);
    }
    if (!orderIds.has(fill.orderId)) {
      note(`fill ${fill.id} has a missing order ${fill.orderId}`);
    }
    const sound =
      Number.isFinite(fill.quantity) &&
      fill.quantity > 0 &&
      Number.isFinite(fill.price) &&
      fill.price > 0 &&
      Number.isFinite(fill.commission) &&
      fill.commission >= 0;
    if (!sound) {
      note(`fill ${fill.id} has an invalid quantity, price or commission`);
    }
  }

  const held = new Map<EntityId, Set<string>>();
  for (const position of state.positions) {
    const key = instrumentKey(position.instrument.market);
    if (!accounts.has(position.accountId)) {
      note(`position in ${key} belongs to missing account ${position.accountId}`);
    }
    let accountKeys = held.get(position.accountId);
    if (accountKeys === undefined) {
      accountKeys = new Set<string>();
      held.set(position.accountId, accountKeys);
    }
    if (accountKeys.has(key)) {
      note(`duplicate position in ${key}`);
    } else {
      accountKeys.add(key);
    }
    if (
      !Number.isFinite(position.signedQuantity) ||
      position.signedQuantity === 0 ||
      !Number.isFinite(position.averageEntryPrice)
    ) {
      note(`position in ${key} is invalid`);
    }
    instrumentIssues(position.instrument, `position in ${key}`, note);
  }

  const rows: readonly (readonly [string, readonly EntityId[]])[] = [
    ['order event', state.orderEvents.map((event) => event.accountId)],
    ['closed trade', state.closedTrades.map((trade) => trade.accountId)],
    ['journal entry', state.journal.map((entry) => entry.accountId)],
  ];
  for (const [what, owners] of rows) {
    let missing = 0;
    for (const id of owners) {
      if (!accounts.has(id)) {
        missing += 1;
      }
    }
    if (missing > 0) {
      note(`${missing} ${what}(s) belong to a missing account`);
    }
  }

  return issues;
}
