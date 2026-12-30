export const setupAuditEvents = {
  loginProviderChanged: 'login_provider_changed',
  hubSetUp: 'hub_set_up',
  hubIdentityCreated: 'hub_identity_created',
  encryptionKeyReplaced: 'encryption_key_replaced',
  backupExported: 'hub_backup_exported',
  backupRestored: 'hub_backup_restored',
} as const;

export const setupDiagnosticMessages = {
  auditDirectoryFailed: 'Could not create the Hub audit log directory.\n',
} as const;

export const OWNER_SOCKET_CONNECTION_REFUSED = 'ECONNREFUSED';

export const OWNER_SOCKET_CHECK_TIMEOUT_MS = 2_000;
