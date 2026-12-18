// First-run setup: the one password of the app, typed twice, and on another device than the
// server's own the setup code from its log. The password's rules are the server's own
// schema (`SetupRequest`: at least 8 characters, any characters, the two the same), checked here
// first so a mistake is told at once and in the field it is about.
import {
  PASSWORD_MAX_CHARS,
  PASSWORD_MIN_CHARS,
  SetupRequest,
  type SetupStatus,
} from '@md/protocol/auth';
import { API_ROUTES } from '@md/protocol/rest';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { type FormEvent, useState } from 'react';
import { useNavigate } from 'react-router';
import { ApiFailure, isApiFailure } from '../api/client.ts';
import { useApi } from '../app/services.tsx';
import { describeError, type Messages, useMessages } from '../i18n/index.ts';
import { Button } from '../ui/Button.tsx';
import { StatusMessage } from '../ui/StatusMessage.tsx';
import { TextField } from '../ui/TextField.tsx';
import { AuthLayout } from './AuthLayout.tsx';
import { SETUP_KEY, signedIn } from './session.ts';

type Field = 'code' | 'password' | 'confirmation';
type FieldErrors = Partial<Record<Field, string>>;

/** Translates setup issues into messages from `m`, without relying on Zod English text. */
function fieldErrors(
  issues: readonly { readonly path: readonly PropertyKey[] }[],
  password: string,
  m: Messages,
): FieldErrors {
  const errors: FieldErrors = {};
  const length = [...password].length;
  for (const issue of issues) {
    const [field] = issue.path;
    if (field === 'password' && errors.password === undefined) {
      if (length < PASSWORD_MIN_CHARS)
        errors.password = m.auth.passwordTooShort(PASSWORD_MIN_CHARS);
      else if (length > PASSWORD_MAX_CHARS) {
        errors.password = m.auth.passwordTooLong(PASSWORD_MAX_CHARS);
      } else errors.password = m.errors.codes.invalid_request;
    } else if (field === 'confirmation' && errors.confirmation === undefined) {
      errors.confirmation = m.auth.passwordsMismatch;
    } else if (field === 'code') {
      errors.code = m.errors.codes.invalid_setup_code;
    }
  }
  return errors;
}

/** The setup page. */
export function SetupPage() {
  const m = useMessages();
  const api = useApi();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  // The page's loader asked the server; its refusal of a setup without the code says so too.
  const [asksCode, setAsksCode] = useState(
    () => queryClient.getQueryData<SetupStatus>(SETUP_KEY)?.needsCode ?? false,
  );
  const [code, setCode] = useState('');
  const [password, setPassword] = useState('');
  const [confirmation, setConfirmation] = useState('');
  const [errors, setErrors] = useState<FieldErrors>({});
  const setup = useMutation({
    mutationFn: (request: SetupRequest) => api.call(API_ROUTES.auth.setup, { body: request }),
    onSuccess: async (session) => {
      signedIn(queryClient, session);
      await navigate('/', { replace: true });
    },
    onError: async (error) => {
      if (isApiFailure(error, 'setup_already_done')) {
        await navigate('/login', { replace: true });
        return;
      }
      if (isApiFailure(error, 'invalid_setup_code')) {
        setAsksCode(true);
        setErrors({ code: m.errors.codes.invalid_setup_code });
      }
      if (isApiFailure(error, 'invalid_request')) {
        setErrors(fieldErrors(error.problem?.issues ?? [], password, m));
      }
    },
  });
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (setup.isPending) return;
    const request = SetupRequest.safeParse({
      password,
      confirmation,
      ...(asksCode ? { code } : {}),
    });
    if (!request.success) {
      setErrors(fieldErrors(request.error.issues, password, m));
      return;
    }
    setErrors({});
    setup.mutate(request.data);
  };
  const failure =
    setup.error instanceof ApiFailure &&
    !setup.error.is('invalid_request') &&
    !setup.error.is('invalid_setup_code')
      ? describeError(setup.error, m)
      : null;
  return (
    <AuthLayout title={m.auth.setupTitle} description={m.auth.setupDescription}>
      <form className="flex flex-col gap-4" onSubmit={submit} noValidate>
        {asksCode ? (
          <TextField
            label={m.auth.setupCodeLabel}
            autoComplete="off"
            autoCapitalize="characters"
            spellCheck={false}
            autoFocus
            value={code}
            hint={m.auth.setupCodeHint}
            error={errors.code}
            onChange={(event) => {
              setCode(event.target.value);
              setErrors(({ code: _, ...rest }) => rest);
            }}
          />
        ) : null}
        <TextField
          label={m.auth.passwordLabel}
          secret
          autoComplete="new-password"
          autoFocus={!asksCode}
          value={password}
          hint={m.auth.setupHint(PASSWORD_MIN_CHARS)}
          error={errors.password}
          onChange={(event) => {
            setPassword(event.target.value);
            setErrors(({ password: _, ...rest }) => rest);
          }}
        />
        <TextField
          label={m.auth.passwordAgainLabel}
          secret
          autoComplete="new-password"
          value={confirmation}
          error={errors.confirmation}
          onChange={(event) => {
            setConfirmation(event.target.value);
            setErrors(({ confirmation: _, ...rest }) => rest);
          }}
        />
        {failure === null ? null : <StatusMessage tone="error">{failure}</StatusMessage>}
        <Button tone="prominent" size="large" submit busy={setup.isPending}>
          {m.auth.setupButton}
        </Button>
      </form>
    </AuthLayout>
  );
}
