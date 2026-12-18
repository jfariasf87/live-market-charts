// Ported from DegenView src/ui/chart/card/scripts.rs (`apply_pane_action`, `move_pine_instance`)
// (GPL-3.0-only).
// A script pane's buttons act on the script's own instance, so there is one list of what is on the
// chart and in what order: a pane trades places with its neighbour by taking the neighbour's place
// in the instance list, folds to its title strip, or goes. Maximizing is the chart's own view state.
import type { PaneActionEvent } from '@md/chart/api';
import type { PineInstanceConfig, PineInstanceId } from '@md/protocol/layout';
import type { InstanceStatus } from '../pine-runtime/runtime.ts';

/** The scripts with a pane, top to bottom: the visible ones whose script is not an overlay. */
export function paneIds(
  instances: readonly PineInstanceConfig[],
  statuses: ReadonlyMap<PineInstanceId, InstanceStatus>,
): PineInstanceId[] {
  return instances
    .filter(
      (instance) => instance.visible && statuses.get(instance.id)?.declaration?.overlay === false,
    )
    .map((instance) => instance.id);
}

/** `instances` with `id` moved to `index` (clamped); draw order follows list order. */
function moveInstance(
  instances: readonly PineInstanceConfig[],
  id: PineInstanceId,
  index: number,
): PineInstanceConfig[] {
  const from = instances.findIndex((instance) => instance.id === id);
  const moved = [...instances];
  if (from < 0) return moved;
  const [instance] = moved.splice(from, 1);
  if (instance === undefined) return moved;
  moved.splice(Math.min(index, moved.length), 0, instance);
  return moved;
}

/** The instances after a pane's button. */
export function applyPaneAction(
  instances: readonly PineInstanceConfig[],
  panes: readonly PineInstanceId[],
  { instanceId: id, action }: PaneActionEvent,
): readonly PineInstanceConfig[] {
  switch (action) {
    case 'move_up':
    case 'move_down': {
      const position = panes.indexOf(id);
      if (position < 0) return instances;
      const neighbour = panes[action === 'move_up' ? position - 1 : position + 1];
      if (neighbour === undefined) return instances;
      const index = instances.findIndex((instance) => instance.id === neighbour);
      return index < 0 ? instances : moveInstance(instances, id, index);
    }
    case 'toggle_collapse':
      return instances.map((instance) =>
        instance.id === id ? { ...instance, paneCollapsed: !instance.paneCollapsed } : instance,
      );
    case 'remove':
      return instances.filter((instance) => instance.id !== id);
  }
}
