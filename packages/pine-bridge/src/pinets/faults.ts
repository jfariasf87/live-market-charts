// An operation the engine cannot carry out, as the protocol names it (`EngineFault`): bars that are
// not whole or out of order, an unknown feed or instance. Thrown by the engine's feed and instance
// methods and carried across the worker wire as itself.
import type { EngineFault, EngineFaultKind } from '@md/protocol/pine';

/** A protocol `EngineFault`, thrown. Callers decide on `kind`, never on the message. */
export class EngineFaultError extends Error {
  readonly kind: EngineFaultKind;
  readonly fault: EngineFault;

  constructor(fault: EngineFault) {
    super(fault.message);
    this.name = 'EngineFaultError';
    this.kind = fault.kind;
    this.fault = fault;
  }
}
