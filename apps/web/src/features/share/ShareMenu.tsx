// Toolbar Share control: downloads a crisp PNG of the active layout (every chart at its grid
// position with headers and footer, without crosshair, hover or selection marks), and opens the
// system share sheet where the device supports sharing image files.
import { Download, Share2 } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { useExtensions } from '../../app/extensions.ts';
import { useResolvedTheme } from '../../app/media.ts';
import { useMessages } from '../../i18n/index.ts';
import { useToolPlacement } from '../../mobile/placement.ts';
import { LoadingIndicator } from '../../ui/LoadingIndicator.tsx';
import { Menu, MenuItem } from '../../ui/Menu.tsx';
import { ToolbarButton } from '../chart/controls.tsx';
import { useLayoutSession } from '../layout/context.tsx';
import { useTimeZone } from '../settings/zone.ts';
import { canShareImageFile, runShareAction, type ShareAction, type ShareSeams } from './export.ts';

export interface ShareMenuProps {
  /** Wall clock in epoch milliseconds, for the file name and footer timestamp. */
  readonly now: () => number;
  /** Reports a user-facing failure message, or `null` to clear a previous error. */
  readonly onError: (message: string | null) => void;
  /** Optional seams for tests (PNG creation, download, Web Share). */
  readonly seams?: ShareSeams | undefined;
}

/** Toolbar Share button and menu (fits into the More menu and phone menu like other tools). */
export function ShareMenu({ now, onError, seams }: ShareMenuProps) {
  const m = useMessages();
  const { state, charts } = useLayoutSession();
  const theme = useResolvedTheme();
  const timeZone = useTimeZone();
  const { placement, close } = useToolPlacement();
  const Entries = useExtensions().shareEntries;
  const [busy, setBusy] = useState(false);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const active = state.active;
  if (active === null) return null;

  const canShare = seams?.canShare !== undefined ? seams.canShare() : canShareImageFile();

  const trigger = async (action: ShareAction) => {
    if (busy) return;
    if (placement === 'menu') close();
    onError(null);
    setBusy(true);
    try {
      const dpr =
        typeof globalThis.devicePixelRatio === 'number' && globalThis.devicePixelRatio > 0
          ? globalThis.devicePixelRatio
          : 1;
      const result = await runShareAction({
        action,
        layout: active,
        charts,
        theme,
        nowMs: now(),
        timeZone,
        devicePixelRatio: dpr,
        seams,
        messages: m,
      });
      if (!mountedRef.current) return;
      if (!result.ok) onError(result.message);
    } finally {
      if (mountedRef.current) setBusy(false);
    }
  };

  return (
    <Menu
      align="end"
      trigger={
        <ToolbarButton
          aria-label={busy ? m.share.creatingAria : m.share.shareAria}
          title={busy ? m.share.creatingTitle : m.share.shareTitle}
          aria-busy={busy || undefined}
          disabled={busy}
        >
          {busy ? (
            <LoadingIndicator size={16} />
          ) : (
            <Share2 size={16} aria-hidden className="text-text-secondary" />
          )}
          <span className="max-xl:hidden">{busy ? m.share.creatingShort : m.share.shareShort}</span>
        </ToolbarButton>
      }
    >
      <MenuItem
        icon={<Download size={14} aria-hidden />}
        disabled={busy}
        onSelect={() => {
          void trigger('download');
        }}
      >
        {m.share.downloadImage}
      </MenuItem>
      {canShare ? (
        <MenuItem
          icon={<Share2 size={14} aria-hidden />}
          disabled={busy}
          onSelect={() => {
            void trigger('share');
          }}
        >
          {m.share.shareImage}
        </MenuItem>
      ) : null}
      {Entries === undefined ? null : <Entries />}
    </Menu>
  );
}
