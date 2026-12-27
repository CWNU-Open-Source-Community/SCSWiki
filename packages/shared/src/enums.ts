export const userRoles = ['student', 'reviewer', 'admin'] as const;
export const submissionTypes = [
  'course_material',
  'event_entry',
  'page_revision',
  'faq_guide',
  'quick_fix',
] as const;
export const submissionStatuses = [
  'draft',
  'submitted',
  'in_review',
  'approved',
  'rejected',
  'changes_requested',
  'withdrawn',
] as const;
export const gitSyncStatuses = [
  'not_required',
  'pending',
  'syncing',
  'pr_open',
  'synced',
  'failed_retryable',
  'failed_terminal',
] as const;
export const attachmentStatuses = [
  'pending_upload',
  'uploaded',
  'scanning',
  'quarantined',
  'promoting',
  'public',
  'rejected',
  'expired',
  'deleted',
] as const;
export const pointReasons = [
  'quick_fix',
  'faq_guide',
  'event_entry',
  'page_revision',
  'course_material',
  'major_guide',
] as const;
export const botOutputModes = ['standard', 'qq_official_safe'] as const;
export const submissionChannels = ['web', 'cli', 'mcp'] as const; // order = precedence
export const accessTokenKinds = ['device', 'manual'] as const;
export const tokenScopes = ['contribute:read', 'contribute:write'] as const;
