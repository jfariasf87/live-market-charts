// The banner a page served over plain HTTP shows (design, Deployment: HTTPS for phones). Signing in
// sends the password unencrypted, and installing the app, notifications and the clipboard need a
// secure page. `localhost` counts as secure. Put away, it stays away for the rest of the visit.
import { ShieldAlert } from 'lucide-react';
import { useState } from 'react';
import { useMessages } from '../i18n/index.ts';
import { Banner } from '../ui/Banner.tsx';

/** Where the dismissal is kept: the tab's session, so the next visit says it again. */
export const HTTPS_BANNER_KEY = 'md.https-banner-dismissed';

function sessionStore(): Storage | null {
  try {
    return globalThis.sessionStorage ?? null;
  } catch {
    return null;
  }
}

function dismissed(): boolean {
  try {
    return sessionStore()?.getItem(HTTPS_BANNER_KEY) === '1';
  } catch {
    return false;
  }
}

/** The HTTPS banner, when the page is not secure. */
export function HttpsBanner({
  secure = globalThis.isSecureContext,
}: {
  readonly secure?: boolean;
}) {
  const m = useMessages();
  const [hidden, setHidden] = useState(dismissed);
  if (secure || hidden) return null;
  return (
    <Banner
      tone="caution"
      icon={<ShieldAlert size={16} aria-hidden />}
      onDismiss={() => {
        try {
          sessionStore()?.setItem(HTTPS_BANNER_KEY, '1');
        } catch {
          // Kept for this page only.
        }
        setHidden(true);
      }}
    >
      {m.app.httpsBanner}
    </Banner>
  );
}
