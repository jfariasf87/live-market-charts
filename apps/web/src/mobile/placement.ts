// Where a toolbar's tool is shown: in the bar, or in its More menu, where a toolbar button draws
// itself as a row with its name and a plain action puts the menu away.
import { createContext, useContext } from 'react';

export interface ToolPlacement {
  readonly placement: 'bar' | 'menu';
  /** Puts the More menu away. */
  readonly close: () => void;
}

export const ToolPlacementContext = createContext<ToolPlacement>({
  placement: 'bar',
  close: () => undefined,
});

/** Where the tool being drawn is shown. */
export function useToolPlacement(): ToolPlacement {
  return useContext(ToolPlacementContext);
}
