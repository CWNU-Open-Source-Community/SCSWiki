// Every path of the REST API. Values include the version prefix, so a request URL is `apiBase + path`.
export const API_PREFIX = '/api/v1';

// A ':name' argument stays as it is, so ROUTES.submission(':id') is the route pattern for the server.
const part = (value: string) => (/^:[a-z]+$/i.test(value) ? value : encodeURIComponent(value));
const at = (path: string) => `${API_PREFIX}${path}`;

export const ROUTES = {
  // Auth (B3.2)
  authSession: at('/auth/session'),
  authProviders: at('/auth/providers'),
  authEmailRequest: at('/auth/email/request'),
  authEmailVerify: at('/auth/email/verify'),
  authPasswordLogin: at('/auth/password/login'),
  authPassword: at('/auth/password'),
  authOauthStart: (provider: string) => at(`/auth/oauth/${part(provider)}/start`),
  authOauthCallback: (provider: string) => at(`/auth/oauth/${part(provider)}/callback`),
  authLinkConfirm: at('/auth/link/confirm'),
  authLinkDecline: at('/auth/link/decline'),
  authIdentities: at('/auth/identities'),
  authIdentity: (id: string) => at(`/auth/identities/${part(id)}`),
  authMerge: at('/auth/merge'),
  authLogout: at('/auth/logout'),
  authSessions: at('/auth/sessions'),
  authSessionById: (id: string) => at(`/auth/sessions/${part(id)}`),
  authSessionsRevokeOthers: at('/auth/sessions/revoke-others'),
  authGitClaims: at('/auth/git-claims'),
  authGitAuthors: at('/auth/git-authors'),

  // Device sign-in and access tokens
  authDeviceStart: at('/auth/device/start'),
  authDevicePoll: at('/auth/device/poll'),
  authDeviceInspect: at('/auth/device/inspect'),
  authDeviceAuthorize: at('/auth/device/authorize'),
  authDeviceApprove: at('/auth/device/approve'),
  authDeviceDeny: at('/auth/device/deny'),
  authTokenRevoke: at('/auth/token/revoke'),
  meWhoami: at('/me/whoami'),
  meTokens: at('/me/tokens'),
  accountTokens: at('/account/tokens'),
  meToken: (id: string) => at(`/me/tokens/${part(id)}`),

  // Catalog and page source
  catalogCourses: at('/catalog/courses'),
  catalogSearch: at('/catalog/search'),
  pageSource: at('/pages/source'),

  // Submissions and attachments (B3.3, B3.4)
  submissions: at('/submissions'),
  submission: (id: string) => at(`/submissions/${part(id)}`),
  submissionSubmit: (id: string) => at(`/submissions/${part(id)}/submit`),
  submissionWithdraw: (id: string) => at(`/submissions/${part(id)}/withdraw`),
  attachments: at('/attachments'),
  attachment: (id: string) => at(`/attachments/${part(id)}`),
  attachmentComplete: (id: string) => at(`/attachments/${part(id)}/complete`),

  // Admin (B3.4, B3.5)
  adminAttachmentDownload: (id: string) => at(`/admin/attachments/${part(id)}/download`),
  adminAttachmentRescan: (id: string) => at(`/admin/attachments/${part(id)}/rescan`),
  adminQueue: at('/admin/queue'),
  adminSubmissions: at('/admin/submissions'),
  adminSubmission: (id: string) => at(`/admin/submissions/${part(id)}`),
  adminSubmissionAiPrereview: (id: string) => at(`/admin/submissions/${part(id)}/ai-prereview`),
  adminSubmissionClaim: (id: string) => at(`/admin/submissions/${part(id)}/claim`),
  adminSubmissionRelease: (id: string) => at(`/admin/submissions/${part(id)}/release`),
  adminSubmissionApprove: (id: string) => at(`/admin/submissions/${part(id)}/approve`),
  adminSubmissionReject: (id: string) => at(`/admin/submissions/${part(id)}/reject`),
  adminSubmissionRequestChanges: (id: string) =>
    at(`/admin/submissions/${part(id)}/request-changes`),
  adminSubmissionComments: (id: string) => at(`/admin/submissions/${part(id)}/comments`),
  adminSubmissionRemovalPublished: (id: string) =>
    at(`/admin/submissions/${part(id)}/removal-published`),
  adminSubmissionTakedown: (id: string) => at(`/admin/submissions/${part(id)}/takedown`),
  adminGitSync: at('/admin/git-sync'),
  adminGitSyncJob: (id: string) => at(`/admin/git-sync/${part(id)}`),
  adminGitSyncRetry: (id: string) => at(`/admin/git-sync/${part(id)}/retry`),
  adminGitSyncResolve: (id: string) => at(`/admin/git-sync/${part(id)}/resolve`),
  adminGitSyncRun: at('/admin/git-sync/run'),
  adminJobs: at('/admin/jobs'),
  adminJobRetry: (id: string) => at(`/admin/jobs/${part(id)}/retry`),
  adminLedger: at('/admin/ledger'),
  adminLedgerAdjustments: at('/admin/ledger/adjustments'),
  adminLedgerReversal: (id: string) => at(`/admin/ledger/${part(id)}/reversal`),
  adminUsers: at('/admin/users'),
  adminUserRole: (id: string) => at(`/admin/users/${part(id)}/role`),
  adminUserStatus: (id: string) => at(`/admin/users/${part(id)}/status`),
  adminGitClaims: at('/admin/git-claims'),
  adminGitClaimDecision: (id: string) => at(`/admin/git-claims/${part(id)}/decision`),
  adminAudit: at('/admin/audit'),
  adminSystem: at('/admin/system'),
  adminBotClients: at('/admin/bot-clients'),
  adminBotClient: (id: string) => at(`/admin/bot-clients/${part(id)}`),
  adminBotClientRotateSecret: (id: string) => at(`/admin/bot-clients/${part(id)}/rotate-secret`),
  adminBotClientGroups: (id: string) => at(`/admin/bot-clients/${part(id)}/groups`),
  adminBotGroup: (id: string) => at(`/admin/bot-groups/${part(id)}`),
  adminBotGroups: at('/admin/bot/groups'),
  adminBotGroupPush: (id: string) => at(`/admin/bot/groups/${part(id)}`),
  adminBotBroadcast: at('/admin/bot/broadcast'),

  // Public data and the signed-in user (B3.6)
  leaderboard: at('/leaderboard'),
  user: (handle: string) => at(`/users/${part(handle)}`),
  pageContributors: at('/pages/contributors'),
  me: at('/me'),
  meContributions: at('/me/contributions'),
  meProfile: at('/me/profile'),
  meNotifications: at('/me/notifications'),
  meNotificationsRead: at('/me/notifications/read'),
  meQqBindCode: at('/me/qq/bind-code'),
  meQqBindings: at('/me/qq/bindings'),
  meQqBinding: (id: string) => at(`/me/qq/bindings/${part(id)}`),

  // Bots and webhooks (B3.7 to B3.10)
  botMaterials: at('/bot/materials'),
  botEvents: at('/bot/events'),
  botPageLookup: at('/bot/page-lookup'),
  botLeaderboard: at('/bot/leaderboard'),
  botQqBinding: at('/bot/qq-binding'),
  botQqUnbind: at('/bot/qq-binding/unbind'),
  botAsk: at('/bot/ask'),
  botCommand: at('/bot/command'),
  webhookGithub: at('/webhooks/github'),
  webhookQqOfficial: (botClientId: string) => at(`/webhooks/qq-official/${part(botClientId)}`),
} as const;
