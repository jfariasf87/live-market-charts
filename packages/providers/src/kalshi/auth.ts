// Kalshi RSA-PSS SHA-256 (and Ed25519) request signing for authenticated REST & WebSocket calls.
// Uses Node's built-in `node:crypto`; keys are never logged or serialized outside signed headers.
import { constants, createPrivateKey, sign } from 'node:crypto';
import type { EpochMs } from '@md/protocol/base';

export interface KalshiCredentials {
  readonly keyId: string;
  readonly privateKeyPem: string;
}

/**
 * Signs a Kalshi API request (`${timestampMs}${METHOD}${pathWithoutQuery}`) and returns the three
 * `KALSHI-ACCESS-*` headers. Supports RSA keys (RSA-PSS SHA-256, digest-length salt) and Ed25519.
 */
export function buildKalshiAuthHeaders(
  credentials: KalshiCredentials,
  method: string,
  path: string,
  timestampMs: EpochMs,
): Readonly<Record<string, string>> {
  const cleanPath = path.split('?')[0] ?? path;
  const ts = String(Math.trunc(timestampMs));
  const payload = Buffer.from(`${ts}${method.toUpperCase()}${cleanPath}`, 'utf8');
  const key = createPrivateKey(credentials.privateKeyPem);

  let signature: Buffer;
  if (key.asymmetricKeyType === 'ed25519') {
    signature = sign(null, payload, key);
  } else {
    signature = sign('sha256', payload, {
      key,
      padding: constants.RSA_PKCS1_PSS_PADDING,
      saltLength: constants.RSA_PSS_SALTLEN_DIGEST,
    });
  }

  return {
    'KALSHI-ACCESS-KEY': credentials.keyId,
    'KALSHI-ACCESS-TIMESTAMP': ts,
    'KALSHI-ACCESS-SIGNATURE': signature.toString('base64'),
  };
}

/** Validates that a private key PEM can be parsed by Node crypto without exposing key material. */
export function isValidKalshiPrivateKey(privateKeyPem: string): boolean {
  try {
    const key = createPrivateKey(privateKeyPem);
    return (
      key.type === 'private' &&
      (key.asymmetricKeyType === 'rsa' ||
        key.asymmetricKeyType === 'rsa-pss' ||
        key.asymmetricKeyType === 'ed25519')
    );
  } catch {
    return false;
  }
}
