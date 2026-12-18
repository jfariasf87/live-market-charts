// Signing in: the password, and what went wrong in words for the person: a wrong password, too
// many tries (with how long to wait), no server. A sign-in goes back to the page that asked for it.
import { API_ROUTES } from '@md/protocol/rest';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { type FormEvent, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router';
import { ApiFailure, isApiFailure } from '../api/client.ts';
import { useApi } from '../app/services.tsx';
import { describeError, en, type Messages, useMessages } from '../i18n/index.ts';
import { Button } from '../ui/Button.tsx';
import { TextField } from '../ui/TextField.tsx';
import { AuthLayout } from './AuthLayout.tsx';
import { safeNext, signedIn } from './session.ts';

/** What a failed sign-in says. */
export function loginError(error: unknown, messages: Messages = en): string {
  if (!(error instanceof ApiFailure)) return messages.auth.signInFailed;
  if (error.is('invalid_credentials')) return messages.auth.wrongPassword;
  if (error.is('rate_limited')) {
    const seconds = Math.max(Math.ceil((error.problem?.retryAfterMs ?? 0) / 1000), 1);
    return messages.auth.rateLimited(seconds);
  }
  return describeError(error, messages);
}

/** The sign-in page. */
export function LoginPage() {
  const m = useMessages();
  const api = useApi();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const [password, setPassword] = useState('');
  const login = useMutation({
    mutationFn: (typed: string) => api.call(API_ROUTES.auth.login, { body: { password: typed } }),
    onSuccess: async (session) => {
      signedIn(queryClient, session);
      await navigate(safeNext(params.get('next')), { replace: true });
    },
    onError: async (error) => {
      if (isApiFailure(error, 'setup_required')) await navigate('/setup', { replace: true });
    },
  });
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (password === '' || login.isPending) return;
    login.mutate(password);
  };
  return (
    <AuthLayout title={m.auth.signInTitle} description={m.auth.signInDescription}>
      <form className="flex flex-col gap-4" onSubmit={submit} noValidate>
        <TextField
          label={m.auth.passwordLabel}
          secret
          autoComplete="current-password"
          autoFocus
          value={password}
          onChange={(event) => {
            setPassword(event.target.value);
            if (login.isError) login.reset();
          }}
          error={login.isError ? loginError(login.error, m) : null}
        />
        <Button
          tone="prominent"
          size="large"
          submit
          busy={login.isPending}
          disabled={password === ''}
        >
          {m.auth.signInButton}
        </Button>
      </form>
    </AuthLayout>
  );
}
