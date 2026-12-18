// What the password form checks before it sends a change: the protocol's own rules
// (`PasswordChange`), each said under the field it is about, in words for the person.
import { PASSWORD_MAX_CHARS, PASSWORD_MIN_CHARS, PasswordChange } from '@md/protocol/auth';
import { en, type Messages } from '../../i18n/index.ts';

/** The form's fields, as `POST /auth/password` takes them. */
export interface PasswordFields {
  readonly currentPassword: string;
  readonly newPassword: string;
  readonly confirmation: string;
}

export type PasswordErrors = Partial<Record<keyof PasswordFields, string>>;

const FIELDS = ['currentPassword', 'newPassword', 'confirmation'] as const;

function isField(value: unknown): value is keyof PasswordFields {
  return FIELDS.some((field) => field === value);
}

/** What stops `fields` being sent, by field; empty when nothing does. */
export function passwordErrors(fields: PasswordFields, messages: Messages = en): PasswordErrors {
  const checked = PasswordChange.safeParse(fields);
  if (checked.success) return {};
  const errors: Record<string, string> = {};
  const newLength = [...fields.newPassword].length;
  for (const issue of checked.error.issues) {
    const field = issue.path[0];
    if (!isField(field) || errors[field] !== undefined) continue;
    if (field === 'currentPassword') {
      errors[field] = messages.settings.account.enterCurrentPassword;
    } else if (field === 'newPassword') {
      if (fields.newPassword === '') {
        errors[field] = messages.settings.account.enterNewPassword(PASSWORD_MIN_CHARS);
      } else if (newLength < PASSWORD_MIN_CHARS) {
        errors[field] = messages.auth.passwordTooShort(PASSWORD_MIN_CHARS);
      } else if (newLength > PASSWORD_MAX_CHARS) {
        errors[field] = messages.auth.passwordTooLong(PASSWORD_MAX_CHARS);
      } else if (fields.newPassword === fields.currentPassword) {
        errors[field] = messages.auth.passwordSameAsCurrent;
      } else {
        errors[field] = messages.errors.codes.invalid_request;
      }
    } else if (field === 'confirmation') {
      errors[field] = messages.auth.passwordsMismatch;
    }
  }
  return errors;
}
