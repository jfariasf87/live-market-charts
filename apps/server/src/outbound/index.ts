// Requests the server makes to addresses people give it: only to the public internet, unless the
// operator allows more.
export { createAddressFilter, isNetwork, isPublicAddress } from './address.ts';
export {
  createOutboundSend,
  type HttpSend,
  type OutboundOptions,
  PrivateAddressError,
} from './send.ts';
