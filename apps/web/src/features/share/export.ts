// Encoding and delivering a composed layout image: PNG blob encoding, browser download, and the
// system share sheet where `navigator.canShare({ files })` supports image files.
import type { ChartEngine } from '@md/chart/engine';
import type { ChartId, Layout } from '@md/protocol/layout';
import type { ResolvedTheme } from '../../app/theme.ts';
import { en, type Messages } from '../../i18n/index.ts';
import { composeLayoutCanvas } from './compose.ts';
import { shareFileName } from './filename.ts';

/** How a share action can deliver the PNG. */
export type ShareAction = 'download' | 'share';

/** Error kinds for layout image export; user-facing text is mapped from the kind alone. */
export type ShareErrorKind = 'no_charts' | 'render_failed' | 'encode_failed' | 'share_failed';

export type ShareOutcome =
  | { readonly ok: true; readonly fileName: string; readonly cancelled?: boolean }
  | { readonly ok: false; readonly kind: ShareErrorKind; readonly message: string };

/** Returns a user-facing error message for `kind` in `messages`. */
export function shareErrorMessage(kind: ShareErrorKind, messages: Messages = en): string {
  return messages.share.errors[kind];
}

/** Whether the browser supports sharing a PNG file through the system share sheet. */
export function canShareImageFile(
  nav: Partial<Navigator> | undefined = globalThis.navigator,
): boolean {
  if (nav === undefined || typeof nav.share !== 'function' || typeof nav.canShare !== 'function') {
    return false;
  }
  if (typeof File === 'undefined') return false;
  try {
    const probe = new File([new Uint8Array(1)], 'layout.png', { type: 'image/png' });
    return nav.canShare({ files: [probe] });
  } catch {
    return false;
  }
}

/** Encodes `canvas` as a PNG `Blob`. Rejects when the browser cannot produce one. */
export function canvasToPngBlob(canvas: HTMLCanvasElement): Promise<Blob> {
  return new Promise<Blob>((resolve, reject) => {
    if (typeof canvas.toBlob !== 'function') {
      reject(new Error('Canvas PNG export is unavailable.'));
      return;
    }
    canvas.toBlob((blob) => {
      if (blob === null) reject(new Error('Canvas produced no PNG data.'));
      else resolve(blob);
    }, 'image/png');
  });
}

/** Triggers a browser file download of `blob` under `fileName`. */
export function downloadPngBlob(
  blob: Blob,
  fileName: string,
  doc: Document = document,
  urls: Pick<typeof URL, 'createObjectURL' | 'revokeObjectURL'> = URL,
): void {
  const href = urls.createObjectURL(blob);
  const link = doc.createElement('a');
  link.href = href;
  link.download = fileName;
  link.rel = 'noopener';
  link.style.display = 'none';
  doc.body.append(link);
  try {
    link.click();
  } finally {
    link.remove();
    // Defer revoking so the browser finishes initiating the download before the URL is freed.
    globalThis.setTimeout(() => urls.revokeObjectURL(href), 1_000);
  }
}

function isAbortError(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'name' in error &&
    (error as { readonly name: unknown }).name === 'AbortError'
  );
}

/** Opens the system share sheet with `blob` as a PNG file. */
export async function sharePngBlob(
  blob: Blob,
  fileName: string,
  title: string,
  nav: Partial<Navigator> | undefined = globalThis.navigator,
): Promise<'shared' | 'cancelled'> {
  if (nav === undefined || typeof nav.share !== 'function') {
    throw new Error('System sharing is not available.');
  }
  const file = new File([blob], fileName, { type: 'image/png' });
  try {
    await nav.share({ files: [file], title });
    return 'shared';
  } catch (error) {
    if (isAbortError(error)) return 'cancelled';
    throw error;
  }
}

/** Testable seams for creating and delivering the layout PNG. */
export interface ShareSeams {
  readonly canShare?: () => boolean;
  readonly createPng?: (input: {
    readonly layout: Layout;
    readonly charts: ReadonlyMap<ChartId, ChartEngine>;
    readonly theme: ResolvedTheme;
    readonly nowMs: number;
    readonly timeZone: string;
    readonly devicePixelRatio: number;
  }) => Promise<Blob>;
  readonly download?: (blob: Blob, fileName: string) => void;
  readonly share?: (blob: Blob, fileName: string, title: string) => Promise<'shared' | 'cancelled'>;
  /** Yields before painting so the busy indicator paints first; tests may replace with an immediate resolve. */
  readonly yieldFrame?: () => Promise<void>;
}

function defaultYieldFrame(): Promise<void> {
  return new Promise<void>((resolve) => {
    if (typeof globalThis.requestAnimationFrame === 'function') {
      globalThis.requestAnimationFrame(() => resolve());
    } else {
      globalThis.setTimeout(resolve, 0);
    }
  });
}

export interface RunShareOptions {
  readonly action: ShareAction;
  readonly layout: Layout;
  readonly charts: ReadonlyMap<ChartId, ChartEngine>;
  readonly theme: ResolvedTheme;
  readonly nowMs: number;
  readonly timeZone: string;
  readonly devicePixelRatio: number;
  readonly seams?: ShareSeams | undefined;
  readonly messages?: Messages | undefined;
}

/** Composes the active layout as a PNG and downloads or shares it. Never throws. */
export async function runShareAction(options: RunShareOptions): Promise<ShareOutcome> {
  const {
    action,
    layout,
    charts,
    theme,
    nowMs,
    timeZone,
    devicePixelRatio,
    seams,
    messages = en,
  } = options;
  const fileName = shareFileName(layout.name, nowMs, timeZone);

  const yieldFrame = seams?.yieldFrame ?? defaultYieldFrame;
  await yieldFrame();

  let blob: Blob;
  if (seams?.createPng !== undefined) {
    try {
      blob = await seams.createPng({
        layout,
        charts,
        theme,
        nowMs,
        timeZone,
        devicePixelRatio,
      });
    } catch {
      return {
        ok: false,
        kind: 'render_failed',
        message: shareErrorMessage('render_failed', messages),
      };
    }
  } else {
    let composed: ReturnType<typeof composeLayoutCanvas>;
    try {
      composed = composeLayoutCanvas({
        layout,
        charts,
        theme,
        nowMs,
        timeZone,
        devicePixelRatio,
        messages,
      });
    } catch {
      return {
        ok: false,
        kind: 'render_failed',
        message: shareErrorMessage('render_failed', messages),
      };
    }
    if (composed === null) {
      return { ok: false, kind: 'no_charts', message: shareErrorMessage('no_charts', messages) };
    }
    try {
      blob = await canvasToPngBlob(composed.canvas);
    } catch {
      return {
        ok: false,
        kind: 'encode_failed',
        message: shareErrorMessage('encode_failed', messages),
      };
    }
  }

  if (action === 'download') {
    try {
      const deliver = seams?.download ?? downloadPngBlob;
      deliver(blob, fileName);
      return { ok: true, fileName };
    } catch {
      return {
        ok: false,
        kind: 'render_failed',
        message: shareErrorMessage('render_failed', messages),
      };
    }
  }

  try {
    const deliver = seams?.share ?? sharePngBlob;
    const status = await deliver(blob, fileName, layout.name);
    return { ok: true, fileName, cancelled: status === 'cancelled' };
  } catch {
    return {
      ok: false,
      kind: 'share_failed',
      message: shareErrorMessage('share_failed', messages),
    };
  }
}
