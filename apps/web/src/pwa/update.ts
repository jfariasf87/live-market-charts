// Keeps an open page on the server's current build. A service worker that has installed an update
// waits, by default, until every tab of the app has closed: with one tab or the installed app
// always open, that is never, and the page keeps running the old build against the new server.

/** What `keepAppCurrent` needs of workbox-window's `Workbox`. */
export interface UpdatingWorker {
  addEventListener(type: 'waiting', listener: () => void): void;
  addEventListener(
    type: 'controlling',
    listener: (event: { readonly isUpdate?: boolean | undefined }) => void,
  ): void;
  /** Asks the waiting worker to take over (`SKIP_WAITING`, which `sw.ts` answers). */
  messageSkipWaiting(): void;
  /** Looks for a new build on the server. */
  update(): Promise<unknown>;
}

/** The page around the worker. */
export interface UpdatingPage {
  reload(): void;
  /** Calls `listener` each time the page comes back into view. */
  onVisible(listener: () => void): void;
}

/**
 * A new build takes over as soon as its worker has installed, and the page then reloads once onto
 * it: the old page would ask for files the server no longer has. The first install of a worker is
 * no update and reloads nothing. The page looks for a new build each time it comes back into view,
 * since a page that never navigates is otherwise checked only once a day.
 */
export function keepAppCurrent(worker: UpdatingWorker, page: UpdatingPage): void {
  let reloading = false;
  worker.addEventListener('waiting', () => worker.messageSkipWaiting());
  worker.addEventListener('controlling', (event) => {
    if (event.isUpdate !== true || reloading) return;
    reloading = true;
    page.reload();
  });
  page.onVisible(() => {
    // Offline, the check fails quietly and runs again on the next visit.
    worker.update().catch(() => undefined);
  });
}

/** The browser's page: a real reload, and `visibilitychange` back to visible. */
export function browserUpdatingPage(): UpdatingPage {
  return {
    reload: () => globalThis.location.reload(),
    onVisible: (listener) => {
      globalThis.document.addEventListener('visibilitychange', () => {
        if (globalThis.document.visibilityState === 'visible') listener();
      });
    },
  };
}
