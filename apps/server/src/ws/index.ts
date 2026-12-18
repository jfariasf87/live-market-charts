// Browser WebSocket fan-out: 4 Hz latest-wins coalescing, WsHub with its socket limits and
// extensions, and the `/api/ws` Fastify route.
export { BarCoalescer, COALESCE_INTERVAL_MS, QuoteCoalescer } from './coalesce.ts';
export {
  adaptWebSocket,
  CLOSE_INTERNAL_ERROR,
  CLOSE_POLICY_VIOLATION,
  CLOSE_TRY_AGAIN_LATER,
  type ClientSocket,
  createWsHub,
  DEFAULT_WS_LIMITS,
  type HubClient,
  MAX_BUFFERED_BYTES,
  type SocketIdentity,
  type WsExtension,
  WsHub,
  type WsHubOptions,
  type WsLimits,
} from './hub.ts';
export {
  createWsRoutes,
  DEFAULT_WS_MAX_PAYLOAD,
  type WsRouteOptions,
  wsRoutes,
} from './routes.ts';
