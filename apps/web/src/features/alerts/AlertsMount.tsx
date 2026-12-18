// Mounted once inside the signed-in frame: registers the PWA service worker, listens to live
// WebSocket alert events to show in-app banners and refresh queries, and hosts the global alert
// composer opened from charts.
import { useQueryClient } from '@tanstack/react-query';
import { Bell, X } from 'lucide-react';
import { useEffect } from 'react';
import { useMessages } from '../../i18n/index.ts';
import { startServiceWorkerRegistration } from '../../pwa/push.ts';
import { TextLink } from '../../ui/TextLink.tsx';
import { useLiveSocket } from '../../ws/LiveSocketProvider.tsx';
import {
  ALERT_EVENTS_KEY,
  type AlertsSeams,
  chartLinkForEvent,
  PINE_ALERTS_KEY,
  PRICE_ALERTS_KEY,
} from './api.ts';
import { PineAlertDialog } from './PineAlertDialog.tsx';
import { PriceAlertDialog } from './PriceAlertDialog.tsx';
import { useAlertUiStore } from './store.ts';

export function AlertsMount({ seams }: { readonly seams?: AlertsSeams }) {
  const m = useMessages();
  const socket = useLiveSocket();
  const queryClient = useQueryClient();
  const composer = useAlertUiStore((state) => state.composer);
  const banners = useAlertUiStore((state) => state.banners);
  const closeComposer = useAlertUiStore((state) => state.closeComposer);
  const pushBanner = useAlertUiStore((state) => state.pushBanner);
  const dismissBanner = useAlertUiStore((state) => state.dismissBanner);

  useEffect(() => {
    startServiceWorkerRegistration();
  }, []);

  useEffect(() => {
    return socket.onAlert((event) => {
      pushBanner(event);
      void queryClient.invalidateQueries({ queryKey: ALERT_EVENTS_KEY });
      void queryClient.invalidateQueries({
        queryKey: event.kind === 'price' ? PRICE_ALERTS_KEY : PINE_ALERTS_KEY,
      });
    });
  }, [socket, queryClient, pushBanner]);

  return (
    <>
      {banners.length > 0 ? (
        <div
          aria-live="polite"
          className="fixed end-4 bottom-[calc(4.5rem+env(safe-area-inset-bottom))] z-40 flex max-h-[60dvh] w-[min(360px,calc(100vw-32px))] flex-col gap-2 overflow-y-auto sm:bottom-4"
        >
          {banners.map((event) => (
            <div
              key={event.id}
              role="status"
              className="flex items-start gap-2.5 rounded-card border border-card-border bg-surface p-3 shadow-float"
            >
              <Bell size={16} aria-hidden className="mt-0.5 shrink-0 text-caution" />
              <div className="min-w-0 flex-1">
                <p className="font-medium text-text">{event.title}</p>
                {event.message.length > 0 ? (
                  <p className="text-caption text-text-secondary">{event.message}</p>
                ) : null}
                <div className="pt-1">
                  <TextLink
                    to={chartLinkForEvent(event)}
                    onClick={() => dismissBanner(event.id)}
                    className="coarse:inline-flex coarse:min-h-11 coarse:items-center"
                  >
                    {m.alerts.actions.openChart}
                  </TextLink>
                </div>
              </div>
              <button
                type="button"
                aria-label={m.alerts.actions.dismissAlert}
                onClick={() => dismissBanner(event.id)}
                className="flex size-7 shrink-0 items-center justify-center rounded-md text-text-secondary hover:bg-hover hover:text-text coarse:size-11"
              >
                <X size={14} aria-hidden />
              </button>
            </div>
          ))}
        </div>
      ) : null}

      <PriceAlertDialog
        open={composer?.kind === 'price'}
        onOpenChange={(open) => {
          if (!open) closeComposer();
        }}
        {...(composer?.kind === 'price' && composer.alert !== undefined
          ? { alert: composer.alert }
          : {})}
        {...(composer?.kind === 'price' && composer.initialMarket !== undefined
          ? { initialMarket: composer.initialMarket }
          : {})}
        {...(composer?.kind === 'price' && composer.initialPrice !== undefined
          ? { initialPrice: composer.initialPrice }
          : {})}
      />

      <PineAlertDialog
        open={composer?.kind === 'pine'}
        onOpenChange={(open) => {
          if (!open) closeComposer();
        }}
        {...(composer?.kind === 'pine' && composer.alert !== undefined
          ? { alert: composer.alert }
          : {})}
        {...(composer?.kind === 'pine' && composer.initialMarket !== undefined
          ? { initialMarket: composer.initialMarket }
          : {})}
        {...(composer?.kind === 'pine' && composer.initialTimeframe !== undefined
          ? { initialTimeframe: composer.initialTimeframe }
          : {})}
        {...(seams?.compileScript === undefined ? {} : { compileScript: seams.compileScript })}
      />
    </>
  );
}
