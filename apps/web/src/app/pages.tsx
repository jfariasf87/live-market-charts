// The frame's own pages: home, which opens the first page of the navigation; a page that does not
// exist; and the page shown when the server could not be reached or a page failed to load.
import { Compass, LayoutGrid, ServerCrash } from 'lucide-react';
import { isRouteErrorResponse, Navigate, useNavigate, useRouteError } from 'react-router';
import { isApiFailure } from '../api/client.ts';
import { describeError, en, type Messages, useMessages } from '../i18n/index.ts';
import { Button } from '../ui/Button.tsx';
import { EmptyState } from '../ui/EmptyState.tsx';
import { TextLink } from '../ui/TextLink.tsx';
import type { Feature } from './feature.ts';
import { navEntries } from './nav.ts';

/** Home: the first page of the navigation, or word that there is none yet. */
export function Home({ features }: { readonly features: readonly Feature[] }) {
  const m = useMessages();
  const [first] = navEntries(features);
  if (first !== undefined) return <Navigate to={first.to} replace />;
  return (
    <EmptyState
      icon={<LayoutGrid size={32} aria-hidden />}
      title={m.app.homeEmptyTitle}
      message={m.app.homeEmptyMessage}
    />
  );
}

/** A page that does not exist. */
export function NotFound() {
  const m = useMessages();
  return (
    <EmptyState
      icon={<Compass size={32} aria-hidden />}
      title={m.app.notFoundTitle}
      message={m.app.notFoundMessage}
      action={<TextLink to="/">{m.app.goToStart}</TextLink>}
    />
  );
}

/** What a failed load says: a server out of reach, or a page that would not load. */
export function routeErrorMessage(
  error: unknown,
  messages: Messages = en,
): {
  readonly title: string;
  readonly message: string;
} {
  if (isApiFailure(error) && error.kind === 'network') {
    return { title: messages.app.unreachableTitle, message: describeError(error, messages) };
  }
  if (isApiFailure(error)) {
    return { title: messages.app.somethingWrongTitle, message: describeError(error, messages) };
  }
  if (isRouteErrorResponse(error) && error.status === 404) {
    return { title: messages.app.notFoundTitle, message: messages.app.notFoundMessage };
  }
  return {
    title: messages.app.pageLoadFailedTitle,
    message: messages.app.pageLoadFailedMessage,
  };
}

/** The page shown when loading failed. */
export function RouteError() {
  const m = useMessages();
  const error = useRouteError();
  const navigate = useNavigate();
  const { title, message } = routeErrorMessage(error, m);
  return (
    <div className="h-full bg-background">
      <EmptyState
        icon={<ServerCrash size={32} aria-hidden />}
        title={title}
        message={message}
        action={
          <Button tone="prominent" onClick={() => void navigate(0)}>
            {m.common.tryAgain}
          </Button>
        }
      />
    </div>
  );
}
