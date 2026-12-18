// The frame of the sign-in pages: the HTTPS banner over a centred card with the app's name. The
// banner matters most here: over plain HTTP the password crosses the network as it was typed.
import type { ReactNode } from 'react';
import { HttpsBanner } from '../app/HttpsBanner.tsx';
import { useMessages } from '../i18n/index.ts';
import { Card } from '../ui/Card.tsx';

export interface AuthLayoutProps {
  readonly title: string;
  readonly description: ReactNode;
  readonly children: ReactNode;
}

/** A sign-in page's frame. */
export function AuthLayout({ title, description, children }: AuthLayoutProps) {
  const m = useMessages();
  return (
    <div className="flex min-h-full flex-col bg-background">
      <HttpsBanner />
      <main className="flex flex-1 items-center justify-center p-4">
        <Card className="flex w-full max-w-sm flex-col gap-5 bg-surface p-6">
          <header className="flex flex-col gap-1">
            <p className="text-caption text-text-secondary">{m.common.appName}</p>
            <h1 className="text-title font-semibold">{title}</h1>
            <p className="text-text-secondary">{description}</p>
          </header>
          {children}
        </Card>
      </main>
    </div>
  );
}
