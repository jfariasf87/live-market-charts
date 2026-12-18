// The REST routes of saved layouts. Only an update replaces a layout's content, so only it is
// revision-checked; every write raises the revision.
import { z } from 'zod';
import { defineRoutes } from '../route/index.ts';
import {
  CreateLayoutBody,
  DuplicateLayoutBody,
  Layout,
  LayoutParams,
  LayoutSummary,
  RenameLayoutBody,
  UpdateLayoutBody,
} from './layout.ts';

export const routes = defineRoutes({
  /** Every layout, most recently updated first. */
  listLayouts: { method: 'GET', path: '/layouts', response: z.array(LayoutSummary) },
  getLayout: { method: 'GET', path: '/layouts/:id', params: LayoutParams, response: Layout },
  /** 201 with the new layout. */
  createLayout: { method: 'POST', path: '/layouts', body: CreateLayoutBody, response: Layout },
  /** Replaces the layout's content; 409 `revision_conflict` when it changed since it was read. */
  updateLayout: {
    method: 'PUT',
    path: '/layouts/:id',
    params: LayoutParams,
    body: UpdateLayoutBody,
    response: Layout,
  },
  /** Renames without touching the content; the summary carries the new revision. */
  renameLayout: {
    method: 'PATCH',
    path: '/layouts/:id',
    params: LayoutParams,
    body: RenameLayoutBody,
    response: LayoutSummary,
  },
  /** 201 with the copy. */
  duplicateLayout: {
    method: 'POST',
    path: '/layouts/:id/duplicate',
    params: LayoutParams,
    body: DuplicateLayoutBody,
    response: Layout,
  },
  deleteLayout: { method: 'DELETE', path: '/layouts/:id', params: LayoutParams, response: null },
});
