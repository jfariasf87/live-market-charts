// Secrets vault: master key loading, AES-256-GCM sealing/opening, SecretState and write helpers,
// and in-memory secret redaction for logs and error paths.
export {
  decodeMasterKey,
  type LoadMasterKeyOptions,
  loadMasterKey,
  MASTER_KEY_BYTES,
  MASTER_KEY_ENV,
  type MasterKeyError,
  type MasterKeyResult,
  type MasterKeySource,
  masterKeyPath,
} from './key.ts';
export {
  applySecretWrite,
  type CreateVaultResult,
  createSecretVault,
  isVaultError,
  type OpenVaultResult,
  openSecretVault,
  REDACTED,
  type Redactor,
  SEALED_VERSION,
  SecretVault,
  type SecretVaultOptions,
  secretState,
  type VaultError,
} from './vault.ts';
