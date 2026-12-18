// The Account section: every signed-in browser, this one marked, each with Sign Out (this one asks
// first, and then the app goes to the sign-in page); and changing the password, which needs the
// current one and signs every other browser out.
import { PASSWORD_MIN_CHARS, type Session } from '@md/protocol/auth';
import { API_ROUTES } from '@md/protocol/rest';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { type FormEvent, useState } from 'react';
import { useNavigate } from 'react-router';
import { isApiFailure } from '../../api/client.ts';
import { useApi } from '../../app/services.tsx';
import { signedOut } from '../../auth/session.ts';
import { useMessages } from '../../i18n/index.ts';
import { Button } from '../../ui/Button.tsx';
import { Card } from '../../ui/Card.tsx';
import { ConfirmDialog } from '../../ui/Dialog.tsx';
import { LoadingIndicator } from '../../ui/LoadingIndicator.tsx';
import { StatusMessage } from '../../ui/StatusMessage.tsx';
import { TextField } from '../../ui/TextField.tsx';
import { SESSIONS_KEY, sessionsQuery } from './api.ts';
import { deviceName } from './devices.ts';
import { failureMessage } from './messages.ts';
import { type PasswordErrors, type PasswordFields, passwordErrors } from './password.ts';

const when = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });

/** One signed-in browser and its Sign Out. */
function SessionRow({
  session,
  onSignOut,
  busy,
}: {
  readonly session: Session;
  readonly onSignOut: () => void;
  readonly busy: boolean;
}) {
  const m = useMessages();
  const details = [
    m.settings.account.signedInAt(when.format(session.createdAt)),
    m.settings.account.lastActiveAt(when.format(session.lastSeenAt)),
    ...(session.address === undefined ? [] : [session.address]),
  ];
  return (
    <li className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 px-4 py-3">
      <div className="flex min-w-0 flex-col gap-0.5">
        <p className="flex flex-wrap items-baseline gap-x-2">
          <span className="font-medium">{deviceName(session.userAgent, m)}</span>
          {session.current ? (
            <span className="text-caption text-text-secondary">
              {m.settings.account.thisDevice}
            </span>
          ) : null}
        </p>
        <p className="text-caption break-words text-text-secondary">{details.join(' · ')}</p>
      </div>
      <Button tone="quiet" busy={busy} onClick={onSignOut}>
        {m.settings.account.signOut}
      </Button>
    </li>
  );
}

/** Every signed-in browser. */
function Sessions() {
  const m = useMessages();
  const api = useApi();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const sessions = useQuery(sessionsQuery(api));
  const [asking, setAsking] = useState(false);
  const revoke = useMutation({
    mutationFn: (session: Session) =>
      api.call(API_ROUTES.auth.revokeSession, { params: { id: session.id } }).catch((error) => {
        // One signed out meanwhile is gone already: what was asked is done.
        if (isApiFailure(error, 'not_found')) return null;
        throw error;
      }),
    onSuccess: async (_answer, session) => {
      if (session.current) {
        setAsking(false);
        signedOut(queryClient);
        await navigate('/login', { replace: true });
        return;
      }
      await queryClient.invalidateQueries({ queryKey: SESSIONS_KEY });
    },
  });
  if (sessions.isPending) {
    return (
      <div className="flex justify-center p-4">
        <LoadingIndicator size={20} label={m.settings.account.loadingDevices} />
      </div>
    );
  }
  if (sessions.isError) {
    return (
      <div className="flex flex-col items-start gap-2 p-4">
        <p className="text-text-secondary">
          {m.settings.account.devicesLoadFailed(failureMessage(sessions.error, m))}
        </p>
        <Button onClick={() => void sessions.refetch()}>{m.common.tryAgain}</Button>
      </div>
    );
  }
  const current = sessions.data.sessions.find((session) => session.current);
  return (
    <>
      <ul className="divide-y divide-separator">
        {sessions.data.sessions.map((session) => (
          <SessionRow
            key={session.id}
            session={session}
            busy={revoke.isPending && revoke.variables?.id === session.id}
            onSignOut={() => {
              if (session.current) setAsking(true);
              else revoke.mutate(session);
            }}
          />
        ))}
      </ul>
      {revoke.isError ? (
        <div className="px-4 pb-3">
          <StatusMessage tone="error">
            {m.settings.account.notSignedOut(failureMessage(revoke.error, m))}
          </StatusMessage>
        </div>
      ) : null}
      <ConfirmDialog
        open={asking}
        onOpenChange={setAsking}
        title={m.settings.account.signOutConfirmTitle}
        message={m.settings.account.signOutConfirmMessage}
        action={m.settings.account.signOut}
        destructive
        busy={revoke.isPending}
        onAction={() => {
          if (current !== undefined) revoke.mutate(current);
        }}
      />
    </>
  );
}

const EMPTY: PasswordFields = { currentPassword: '', newPassword: '', confirmation: '' };

/** Changing the password. */
function PasswordForm() {
  const m = useMessages();
  const api = useApi();
  const queryClient = useQueryClient();
  const [fields, setFields] = useState<PasswordFields>(EMPTY);
  const [errors, setErrors] = useState<PasswordErrors>({});
  const [done, setDone] = useState(false);
  const change = useMutation({
    mutationFn: (body: PasswordFields) => api.call(API_ROUTES.auth.changePassword, { body }),
    onSuccess: async () => {
      setFields(EMPTY);
      setDone(true);
      // A change signs every other browser out.
      await queryClient.invalidateQueries({ queryKey: SESSIONS_KEY });
    },
    onError: (error) => {
      if (isApiFailure(error, 'invalid_credentials')) {
        setErrors({ currentPassword: m.settings.account.wrongCurrentPassword });
      }
    },
  });
  const edit = (field: keyof PasswordFields, value: string) => {
    setFields((held) => ({ ...held, [field]: value }));
    setErrors((held) => ({ ...held, [field]: undefined }));
    setDone(false);
  };
  const onSubmit = (event: FormEvent) => {
    event.preventDefault();
    if (change.isPending) return;
    const found = passwordErrors(fields, m);
    setErrors(found);
    if (Object.keys(found).length === 0) change.mutate(fields);
  };
  const otherFailure =
    change.isError && !isApiFailure(change.error, 'invalid_credentials') ? change.error : null;
  return (
    <form onSubmit={onSubmit} className="flex flex-col gap-3 p-4">
      <TextField
        label={m.settings.account.currentPasswordLabel}
        secret
        autoComplete="current-password"
        value={fields.currentPassword}
        error={errors.currentPassword ?? null}
        onChange={(event) => edit('currentPassword', event.target.value)}
        className="max-w-sm"
      />
      <TextField
        label={m.settings.account.newPasswordLabel}
        secret
        autoComplete="new-password"
        hint={m.settings.account.newPasswordHint(PASSWORD_MIN_CHARS)}
        value={fields.newPassword}
        error={errors.newPassword ?? null}
        onChange={(event) => edit('newPassword', event.target.value)}
        className="max-w-sm"
      />
      <TextField
        label={m.settings.account.newPasswordAgainLabel}
        secret
        autoComplete="new-password"
        value={fields.confirmation}
        error={errors.confirmation ?? null}
        onChange={(event) => edit('confirmation', event.target.value)}
        className="max-w-sm"
      />
      <div className="flex flex-wrap items-center gap-3">
        <Button submit tone="prominent" busy={change.isPending}>
          {m.settings.account.changePasswordButton}
        </Button>
        {done ? (
          <StatusMessage tone="success">{m.settings.account.passwordChanged}</StatusMessage>
        ) : null}
      </div>
      {otherFailure === null ? null : (
        <StatusMessage tone="error">
          {m.settings.account.passwordChangeFailed(failureMessage(otherFailure, m))}
        </StatusMessage>
      )}
    </form>
  );
}

/** Account: the signed-in devices and the password. */
export function AccountSection() {
  const m = useMessages();
  return (
    <>
      <section className="flex flex-col gap-2">
        <h2 className="px-1 text-body font-semibold">{m.settings.account.devicesHeading}</h2>
        <Card>
          <Sessions />
        </Card>
      </section>
      <section className="flex flex-col gap-2">
        <h2 className="px-1 text-body font-semibold">{m.settings.account.passwordHeading}</h2>
        <Card>
          <PasswordForm />
        </Card>
      </section>
    </>
  );
}
