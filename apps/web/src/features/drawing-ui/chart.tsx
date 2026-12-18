// What the drawing tools put on the chart page: the provider around the page, the rail beside the
// chart (a phone has the toolbar's button and its sheet instead), and, given to the chart view,
// the drawing layer the chart is made with and what floats over it: the favorites bar, the
// toolbar over a selection, the editor in place, the drawing's menu, its properties, and word of
// drawings that did not load or did not save.
import type { DrawingPort } from '@md/chart/api';
import type { ChartEngine } from '@md/chart/engine';
import { TriangleAlert } from 'lucide-react';
import { type ReactNode, useEffect, useRef } from 'react';
import { useLayout } from '../../app/media.ts';
import { useMessages } from '../../i18n/index.ts';
import { Banner } from '../../ui/Banner.tsx';
import { Button } from '../../ui/Button.tsx';
import { useDrawingUi } from './context.tsx';
import { DrawingMenu } from './DrawingMenu.tsx';
import { FavoritesBar } from './FavoritesBar.tsx';
import { FloatingToolbar } from './FloatingToolbar.tsx';
import { PropertiesDialog } from './PropertiesDialog.tsx';
import { TextEditor } from './TextEditor.tsx';
import { ToolRail } from './ToolRail.tsx';

export { DrawingProvider } from './context.tsx';
export { DrawingToolsButton } from './ToolSheet.tsx';

/** The rail beside the chart on a desktop or a tablet; a phone has the toolbar's sheet. */
export function DrawingRail() {
  const layout = useLayout();
  return layout === 'phone' ? null : <ToolRail />;
}

/** Word of drawings that did not load, or of changes that did not save, each with a retry. */
function DrawingNotices() {
  const m = useMessages();
  const ui = useDrawingUi();
  const { phase, loadError, save, saveError } = ui.state;
  const session = ui.session;
  let notice: ReactNode = null;
  if (phase === 'failed') {
    notice = (
      <Banner
        tone="caution"
        icon={<TriangleAlert size={16} aria-hidden />}
        action={
          <Button tone="quiet" onClick={() => void session?.start()}>
            {m.common.tryAgain}
          </Button>
        }
      >
        {m.drawing.loadFailed(loadError ?? '')}
      </Banner>
    );
  } else if (save === 'failed') {
    notice = (
      <Banner
        tone="caution"
        icon={<TriangleAlert size={16} aria-hidden />}
        action={
          <Button tone="quiet" onClick={() => session?.retrySave()}>
            {m.common.tryAgain}
          </Button>
        }
      >
        {m.drawing.saveFailed(saveError ?? '')}
      </Banner>
    );
  }
  return notice === null ? null : <div className="absolute inset-x-0 top-0 z-20">{notice}</div>;
}

/** Everything that floats over the chart, once it is made. */
function DrawingOverlay({
  chart,
  host,
}: {
  readonly chart: ChartEngine;
  readonly host: HTMLElement;
}) {
  const ui = useDrawingUi();
  const attach = useRef(ui.attach);
  attach.current = ui.attach;
  useEffect(() => attach.current(chart, host), [chart, host]);
  return (
    <>
      <FavoritesBar />
      <FloatingToolbar />
      <TextEditor />
      <DrawingMenu />
      <PropertiesDialog />
      <DrawingNotices />
    </>
  );
}

/** What the chart view takes from the drawing tools. */
export interface ChartDrawings {
  readonly drawings: DrawingPort;
  readonly overlay: (chart: ChartEngine, host: HTMLElement) => ReactNode;
}

const overlay = (chart: ChartEngine, host: HTMLElement): ReactNode => (
  <DrawingOverlay chart={chart} host={host} />
);

/** What the chart view takes from the drawing tools: the layer it is made with, and its overlay. */
export function useChartDrawings(): ChartDrawings {
  const ui = useDrawingUi();
  return { drawings: ui.layer, overlay };
}
