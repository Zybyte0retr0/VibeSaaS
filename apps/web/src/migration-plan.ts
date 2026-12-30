import { photoMigration } from './photo-migration.ts';
import { workspaceMigration } from './workspace-migration.ts';
import { identityGuardMigration, identityMigration } from './identity-migration.ts';
import { migrations } from './migrations.ts';
import { agentAuditMigration, agentLeaseMigration, dispatchGrantMigration } from './agent-migration.ts';
import { dmMigration } from './dm-migration.ts';
import { threadMigration } from './thread-migration.ts';
import { projectMigration } from './project-migration.ts';
import { communityActionActorMigration, communityMigration } from './community-migration.ts';
import { communityThreadMigration } from './community-thread-migration.ts';
import { pinMigration } from './pin-migration.ts';
import { postMigration } from './post-migration.ts';
import { skillMigration } from './skill-migration.ts';
import { dashboardMigration } from './dashboard-migration.ts';
import { perfIndexMigration } from './perf-migration.ts';
import { searchIndexMigration } from './search-migration.ts';
import { sessionExpiryMigration } from './session-migration.ts';
import { devProfileMigration } from './devprofile-migration.ts';
import { accountRemovalMigration } from './account-migration.ts';
import { accountSecurityMigration, totpSealedMigration } from './security-migration.ts';
import { presenceMigration } from './presence-migration.ts';
import { profileReportMigration } from './profile-report-migration.ts';
import { profileNoticeMigration } from './profile-notice-migration.ts';
import { messageEditMigration } from './message-edit-migration.ts';
import { messageSearchMigration } from './message-search-migration.ts';
import { loginMigration } from './login-migration.ts';
import { privacyMigration } from './privacy-migration.ts';
import { lifecycleMigration } from './lifecycle-migration.ts';
import { incidentMigration } from './incident-migration.ts';
import { auditMigration } from './audit-migration.ts';
import { workspacePolicyMigration } from './workspace-policy-migration.ts';
import { incidentScopeMigration } from './incident-scope-migration.ts';
import { guestExpiryMigration } from './guest-expiry-migration.ts';
import { ageDeclarationMigration } from './age-migration.ts';
import { passkeyMigration } from './passkey-migration.ts';
import { auditChainMigration } from './audit-chain-migration.ts';
import { emergencyMigration } from './emergency-migration.ts';
import { sessionRotationMigration } from './session-rotation-migration.ts';
import { securityAlertMigration } from './security-alert-migration.ts';
import { sessionStrengthMigration } from './session-strength-migration.ts';
import { stepupMigration } from './stepup-migration.ts';
import { reactionMigration } from './reaction-migration.ts';
import { loginLimitMigration } from './login-limit-migration.ts';
import { integrationMigration } from './integration-migration.ts';
import { rlsWriteMigration } from './rls-write-migration.ts';
import { limitNoticesMigration } from './limit-notices-migration.ts';
import { agentChatMigration } from './agent-chat-migration.ts';
import { deviceLinkMigration } from './device-link-migration.ts';
import { multiAdapterMigration } from './multi-adapter-migration.ts';
import { recoveryMigration } from './recovery-migration.ts';
import { sendKeyMigration } from './send-key-migration.ts';
import { feedSocialMigration } from './feed-social-migration.ts';
import { credentialReauthMigration } from './credential-reauth-migration.ts';
import { feedNoticeMigration } from './feed-notice-migration.ts';
import { guestAccessMigration } from './guest-access-migration.ts';
import { credentialMigration } from './credential-migration.ts';
import { communityReactionMigration, communityReplyReportMigration } from './community-reaction-migration.ts';
import { usernameQuarantineMigration } from './username-quarantine-migration.ts';
import { personalMigration } from './personal-migration.ts';

// Keep the same migration order in PGlite and the PostgreSQL schema check.
// Installed versions are a set: v70-core can already have 1005 without 1003/1004.
export const orderedMigrations = [
  ...migrations.map((sql, index) => ({ version: index + 1, sql })),
  agentAuditMigration, dmMigration, threadMigration, projectMigration, dispatchGrantMigration, identityMigration, identityGuardMigration, workspaceMigration,
  {
    version: 1009,
    sql: `ALTER TABLE account ADD COLUMN theme text NOT NULL DEFAULT 'classic'
      CHECK (theme IN ('classic','light','orbit','ocean'))`
  },
  {
    version: 1010,
    sql: `ALTER TABLE account DROP CONSTRAINT account_theme_check,
      ADD CONSTRAINT account_theme_check CHECK (theme IN
        ('classic','light','orbit','ocean','graphite','midnight','contrast'))`
  },
  {
    version: 1011,
    sql: `ALTER TABLE account DROP CONSTRAINT account_theme_check,
      ADD CONSTRAINT account_theme_check CHECK (theme IN
        ('classic','light','orbit','ocean','graphite','midnight','contrast','system'))`
  },
  communityMigration,
  postMigration,
  skillMigration,
  {
    // Terminal theme. Appearance preferences (size, density, motion) stay in the browser, not in the account.
    version: 1020,
    sql: `ALTER TABLE account DROP CONSTRAINT account_theme_check,
      ADD CONSTRAINT account_theme_check CHECK (theme IN
        ('classic','light','orbit','ocean','graphite','midnight','contrast','system','terminal'))`
  },
  perfIndexMigration,
  dashboardMigration,
  sessionExpiryMigration,
  searchIndexMigration,
  devProfileMigration,
  agentLeaseMigration,
  communityActionActorMigration,
  accountRemovalMigration,
  accountSecurityMigration,
  totpSealedMigration,
  presenceMigration,
  profileReportMigration,
  profileNoticeMigration,
  messageEditMigration,
  messageSearchMigration,
  loginMigration,
  privacyMigration,
  lifecycleMigration,
  incidentMigration,
  auditMigration,
  workspacePolicyMigration,
  incidentScopeMigration,
  guestExpiryMigration,
  ageDeclarationMigration,
  passkeyMigration,
  auditChainMigration,
  emergencyMigration,
  sessionRotationMigration,
  securityAlertMigration,
  stepupMigration,
  sessionStrengthMigration,
  reactionMigration,
  communityThreadMigration,
  pinMigration,
  loginLimitMigration,
  integrationMigration,
  rlsWriteMigration,
  communityReactionMigration,
  communityReplyReportMigration,
  agentChatMigration,
  limitNoticesMigration,
  deviceLinkMigration,
  multiAdapterMigration,
  feedSocialMigration,
  feedNoticeMigration,
  guestAccessMigration,
  credentialReauthMigration,
  usernameQuarantineMigration,
  credentialMigration,
  sendKeyMigration,
  recoveryMigration,
  photoMigration,
  personalMigration
];
if (new Set(orderedMigrations.map(item => item.version)).size !== orderedMigrations.length) {
  throw new Error('Identificadores de migração duplicados.');
}

export const prepareMigration = `
  -- Serialize even the first CREATE TABLE, before a table lock is possible.
  SELECT pg_advisory_xact_lock(hashtext('talkbyte.migrations'), 1);
  CREATE TABLE IF NOT EXISTS talkbyte_migration (
    version integer PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now()
  );
  LOCK TABLE talkbyte_migration IN EXCLUSIVE MODE;
  -- Early previews recorded agent audit at 6, before the Feed used that slot.
  UPDATE talkbyte_migration SET version = ${agentAuditMigration.version}
  WHERE version = 6 AND to_regclass('public.agent_job') IS NOT NULL
    AND to_regclass('public.feed_source') IS NULL
    AND NOT EXISTS (SELECT 1 FROM talkbyte_migration WHERE version = ${agentAuditMigration.version})
`;
