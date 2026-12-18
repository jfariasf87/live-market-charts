import type { RouteModule } from '../http/route.ts';
import { createDrawingsRoutes, drawingsRoutes } from './drawings.ts';
import {
  createLayoutRoutes,
  defaultLayoutCopyName,
  layoutRoutes,
  toLayoutSummary,
} from './routes.ts';

/** Combined route module registering saved layouts and per-market drawings. */
export const layoutsRoutes: RouteModule = (deps) => [
  ...layoutRoutes(deps),
  ...drawingsRoutes(deps),
];

export {
  createDrawingsRoutes,
  createLayoutRoutes,
  defaultLayoutCopyName,
  drawingsRoutes,
  layoutRoutes,
  toLayoutSummary,
};
