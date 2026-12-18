// Unauthenticated liveness probe (`GET /api/health`) for container healthchecks.
import { defineRoutes } from '@md/protocol/route';
import { z } from 'zod';
import { defineHandler, type ShellModule } from './route.ts';

export const HealthResponse = z.object({ ok: z.boolean() });
export type HealthResponse = z.infer<typeof HealthResponse>;

export const HEALTH_ROUTES = defineRoutes({
  health: {
    method: 'GET',
    path: '/health',
    response: HealthResponse,
    auth: false,
  },
});

export const healthRoutes: ShellModule = () => [
  defineHandler(HEALTH_ROUTES.health, () => ({ ok: true })),
];
