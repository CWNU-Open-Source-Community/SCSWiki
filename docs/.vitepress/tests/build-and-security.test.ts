import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import type { IncomingMessage, ServerResponse } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import fg from 'fast-glob';
import matter from 'gray-matter';
import { describe, expect, it } from 'vitest';
import type { z } from 'zod';
import {
  adminGitClaimDecisionResponseSchema,
  adminGitClaimItemSchema,
  adminGitClaimsListResponseSchema,
  adminSubmissionResponseSchema,
  approveResponseSchema,
  claimResponseSchema,
  gitSyncDetailResponseSchema,
  gitSyncJobResponseSchema,
  gitSyncJobSchema,
  gitSyncListResponseSchema,
  queueItemSchema,
  queueResponseSchema,
  reviewCommentResponseSchema,
  reviewDecisionResponseSchema,
} from '@scswiki/shared/contracts/admin';
import {
  attachmentDownloadResponseSchema,
  attachmentResponseSchema,
  attachmentSchema,
  createAttachmentResponseSchema,
} from '@scswiki/shared/contracts/attachments';
import {
  authProvidersResponseSchema,
  createGitClaimResponseSchema,
  emailLoginResponseSchema,
  emailRequestResponseSchema,
  emailVerifyResponseSchema,
  gitAuthorsResponseSchema,
  gitClaimsResponseSchema,
  identitiesResponseSchema,
  identitySchema,
  mergeResponseSchema,
  oauthStartResponseSchema,
  revokeSessionsResponseSchema,
  sessionResponseSchema,
  sessionsResponseSchema,
  sessionUserSchema,
  setPasswordResponseSchema,
  stepUpResponseSchema,
} from '@scswiki/shared/contracts/auth';
import {
  leaderboardEntrySchema,
  leaderboardResponseSchema,
} from '@scswiki/shared/contracts/leaderboard';
import {
  contributionsResponseSchema,
  createBindCodeResponseSchema,
  ledgerEntrySchema,
  notificationsResponseSchema,
  pageContributorsResponseSchema,
  publicProfileResponseSchema,
  qqBindingsResponseSchema,
  updateProfileResponseSchema,
} from '@scswiki/shared/contracts/profile';
import {
  submissionResponseSchema,
  submissionsResponseSchema,
} from '@scswiki/shared/contracts/submission-endpoints';
import { payloadSchemaByType } from '@scswiki/shared/contracts/submissions';
import {
  accessTokenSchema,
  createTokenResponseSchema,
  deviceInspectResponseSchema,
  plaintextTokenSchema,
  tokensResponseSchema,
} from '@scswiki/shared/contracts/tokens';
import {
  GIT_CONTRIBUTORS_LOG_FORMAT,
  loadStaticContributorsMap,
  parseGitContributorsLog,
} from '../page-contributors';
import {
  buildPageSourcesManifest,
  computePageSourceEntry,
  shouldIncludePageSource,
} from '../page-sources';
import { isPrivatePageUrl, normalizeSitemapUrl, privatePages } from '../private-pages';
import {
  emitSkill,
  resolveSkillSourcePath,
  SKILL_PUBLIC_PATH,
  skillAssetDevPlugin,
} from '../skill-asset';
import * as adminFixtures from '../theme/mock/fixtures/admin';
import * as authFixtures from '../theme/mock/fixtures/auth';
import * as leaderboardFixtures from '../theme/mock/fixtures/leaderboard';
import * as profileFixtures from '../theme/mock/fixtures/profile';
import * as submissionFixtures from '../theme/mock/fixtures/submissions';
import * as tokenFixtures from '../theme/mock/fixtures/tokens';

const thisDir = path.dirname(fileURLToPath(import.meta.url));
const docsDir = path.resolve(thisDir, '../..');
const repoRoot = path.resolve(docsDir, '..');

function assertValidSchema(label: string, schema: z.ZodTypeAny, value: unknown): void {
  const result = schema.safeParse(value);
  expect(
    result.success,
    result.success ? label : `${label}: ${JSON.stringify(result.error.issues)}`,
  ).toBe(true);
}

describe('build hooks, privatePages parity, page-source hashes, zero-email contributors & mock schema validity', () => {
  describe('privatePages strict 1:1 bidirectional consistency', () => {
    it('contains a page URL if and only if its Markdown frontmatter sets scsPrivate === true', async () => {
      const mdFiles = (
        await fg('**/*.md', {
          cwd: docsDir,
          ignore: ['.vitepress/**'],
        })
      ).sort();

      expect(mdFiles.length).toBeGreaterThan(100);
      expect(new Set(privatePages).size).toBe(privatePages.length);

      const frontmatterPrivateUrls: string[] = [];
      const publicUrls: string[] = [];

      for (const relPath of mdFiles) {
        const raw = await readFile(path.join(docsDir, relPath), 'utf8');
        const { data } = matter(raw);
        const sitemapUrl = normalizeSitemapUrl(relPath);

        if (data.scsPrivate === true) {
          frontmatterPrivateUrls.push(sitemapUrl);
          expect(isPrivatePageUrl(sitemapUrl), relPath).toBe(true);
          expect(isPrivatePageUrl(`https://scswiki.com/${sitemapUrl}`), relPath).toBe(true);
        } else {
          publicUrls.push(sitemapUrl);
        }
      }

      expect(frontmatterPrivateUrls.sort()).toEqual([...privatePages].sort());

      const privateSet = new Set(privatePages);
      for (const pubUrl of publicUrls) {
        expect(privateSet.has(pubUrl), `public page ${pubUrl} must not be in privatePages`).toBe(
          false,
        );
      }
      expect(isPrivatePageUrl('/contribute/')).toBe(false);
      expect(isPrivatePageUrl('/leaderboard/')).toBe(false);
      expect(isPrivatePageUrl('/start/faq')).toBe(false);
      expect(isPrivatePageUrl('/account/device')).toBe(true);
    });
  });

  describe('SKILL.md build emission & dev middleware byte-identical parity (§4.3 & F4)', () => {
    it('emits skills/scswiki-contribute/SKILL.md byte-identical to packages/cli and keeps zero .md in docs/public', async () => {
      const publicMd = await fg('**/*.md', {
        cwd: path.join(docsDir, 'public'),
      });
      expect(publicMd).toEqual([]);

      const sourceBytes = await readFile(resolveSkillSourcePath(repoRoot));
      expect(sourceBytes.byteLength).toBeGreaterThan(500);
      const sourceText = sourceBytes.toString('utf8');
      expect(sourceText).toContain('## 安装与配置（首次接入）');
      expect(sourceText).toContain('claude mcp add -s user');
      expect(sourceText).toContain('codex mcp add');
      expect(sourceText).toContain('mcpServers');
      expect(sourceText).toContain('"command": "cmd"');
      expect(sourceText).toContain('"/c"');

      const tempOutDir = await mkdtemp(path.join(os.tmpdir(), 'scswiki-skill-emit-'));
      try {
        const returnedBytes = await emitSkill(repoRoot, tempOutDir);
        const diskBytes = await readFile(
          path.join(tempOutDir, SKILL_PUBLIC_PATH.replace(/^\/+/, '')),
        );
        expect(Buffer.compare(returnedBytes, sourceBytes)).toBe(0);
        expect(Buffer.compare(diskBytes, sourceBytes)).toBe(0);
      } finally {
        await rm(tempOutDir, { recursive: true, force: true });
      }

      // Also verify Vite dev-server middleware serves the exact same bytes on GET and empty body on HEAD
      const plugin = skillAssetDevPlugin(repoRoot) as {
        configureServer?: (server: {
          config: { base: string };
          middlewares: {
            use: (
              fn: (
                req: IncomingMessage,
                res: ServerResponse,
                next: (err?: unknown) => void,
              ) => Promise<void> | void,
            ) => void;
          };
        }) => void;
      };
      let handler:
        | ((
            req: IncomingMessage,
            res: ServerResponse,
            next: (err?: unknown) => void,
          ) => Promise<void> | void)
        | null = null;
      plugin.configureServer?.({
        config: { base: '/sub/' },
        middlewares: {
          use(fn) {
            handler = fn;
          },
        },
      });
      expect(handler).toBeTypeOf('function');

      const invoke = async (method: string, url: string) => {
        const headers: Record<string, string> = {};
        let statusCode = 0;
        let endedBody: unknown;
        let nextCalled = false;
        await handler!(
          { method, url } as IncomingMessage,
          {
            set statusCode(code: number) {
              statusCode = code;
            },
            get statusCode() {
              return statusCode;
            },
            setHeader(k: string, v: string) {
              headers[k.toLowerCase()] = v;
            },
            end(body?: unknown) {
              endedBody = body;
            },
          } as unknown as ServerResponse,
          () => {
            nextCalled = true;
          },
        );
        return { statusCode, headers, endedBody, nextCalled };
      };

      const getRes = await invoke('GET', `/sub${SKILL_PUBLIC_PATH}?v=1`);
      expect(getRes.nextCalled).toBe(false);
      expect(getRes.statusCode).toBe(200);
      expect(getRes.headers['content-type']).toBe('text/markdown; charset=utf-8');
      expect(Buffer.isBuffer(getRes.endedBody)).toBe(true);
      expect(Buffer.compare(getRes.endedBody as Buffer, sourceBytes)).toBe(0);

      const headRes = await invoke('HEAD', SKILL_PUBLIC_PATH);
      expect(headRes.nextCalled).toBe(false);
      expect(headRes.statusCode).toBe(200);
      expect(headRes.endedBody).toBeUndefined();

      const missRes = await invoke('GET', '/start/faq');
      expect(missRes.nextCalled).toBe(true);
    });
  });

  describe('page-source SHA-256 parity with Git blobs and raw file bytes', () => {
    it('matches git cat-file blob HEAD:docs/<page> SHA-256 and raw file bytes without normalisation', async () => {
      const manifest = await buildPageSourcesManifest(docsDir);
      expect(manifest.version).toBe(1);
      expect(manifest.commit).toMatch(/^[0-9a-f]{40}$/);

      const trackedPages = [
        'start/faq.md',
        'events/icpc.md',
        'services/transfer-major.md',
        'start/sh.md',
      ] as const;

      // An author runs this suite before committing, so a page with a pending edit is compared with the file.
      const edited = execFileSync('git', ['diff', '--name-only', 'HEAD', '--', 'docs'], {
        cwd: repoRoot,
        encoding: 'utf8',
      }).split('\n');

      for (const relPath of trackedPages) {
        const rawDiskBytes = await readFile(path.join(docsDir, relPath));
        const gitBlob = edited.includes(`docs/${relPath}`)
          ? rawDiskBytes
          : execFileSync('git', ['cat-file', 'blob', `HEAD:docs/${relPath}`], { cwd: repoRoot });
        const expectedSha256 = createHash('sha256').update(gitBlob).digest('hex');

        const computed = computePageSourceEntry(rawDiskBytes);
        const fromManifest = manifest.pages[relPath];

        expect(fromManifest, relPath).toBeDefined();
        expect(computed.sha256, relPath).toBe(expectedSha256);
        expect(computed.bytes, relPath).toBe(gitBlob.byteLength);
        expect(fromManifest?.sha256, relPath).toBe(expectedSha256);
        expect(fromManifest?.bytes, relPath).toBe(gitBlob.byteLength);
        expect(fromManifest?.title.length, relPath).toBeGreaterThan(0);
      }

      // Also verify modified or tracked guidance pages (e.g. about/privacy-boundary.md) match raw file bytes
      // and match HEAD git blob whenever working-tree bytes equal HEAD.
      const privacyRel = 'about/privacy-boundary.md';
      const privacyRaw = await readFile(path.join(docsDir, privacyRel));
      const privacyExpectedSha = createHash('sha256').update(privacyRaw).digest('hex');
      const privacyEntry = manifest.pages[privacyRel];
      expect(privacyEntry).toBeDefined();
      expect(privacyEntry?.sha256).toBe(privacyExpectedSha);
      expect(privacyEntry?.bytes).toBe(privacyRaw.byteLength);
      expect(computePageSourceEntry(privacyRaw).sha256).toBe(privacyExpectedSha);

      const headPrivacyBlob = execFileSync('git', ['cat-file', 'blob', `HEAD:docs/${privacyRel}`], {
        cwd: repoRoot,
      });
      if (privacyRaw.equals(headPrivacyBlob)) {
        const headSha = createHash('sha256').update(headPrivacyBlob).digest('hex');
        expect(privacyEntry?.sha256).toBe(headSha);
      }

      // meta_exempt pages and events/index.md must never be emitted in page-source manifest
      expect(shouldIncludePageSource('events/index.md', {})).toBe(false);
      expect(shouldIncludePageSource('account/index.md', { meta_exempt: true })).toBe(false);
      expect(manifest.pages['events/index.md']).toBeUndefined();
      expect(manifest.pages['account/index.md']).toBeUndefined();
    });
  });

  describe('page-contributors parser zero email leak guarantee', () => {
    it('parses human authors, GitHub noreply IDs/logins, Co-authored-by, filters bots & anonymous trailers, and leaks zero @ or email substrings', () => {
      expect(GIT_CONTRIBUTORS_LOG_FORMAT).toBe('%x1e%an%x1f%ae%x1f%B%x1f');

      const makeRecord = (name: string, email: string, body: string, files: string[]) =>
        `\x1e${name}\x1f${email}\x1f${body}\x1f${files.join('\n')}`;

      const fixtureLog = [
        makeRecord(
          '张三',
          'zhangsan@qq.com',
          'docs: update freshman faq\n\nCo-authored-by: 李四 <lisi@stu.cwnu.edu.cn>\nCo-authored-by: dependabot[bot] <49699333+dependabot[bot]@users.noreply.github.com>',
          ['docs/start/faq.md', 'README.md'],
        ),
        makeRecord(
          'Octocat',
          '123456+octocat@users.noreply.github.com',
          'docs: add icpc notes\n\nCo-authored-by: Alice <alice@users.noreply.github.com>',
          ['docs/start/faq.md', 'docs/events/icpc.md'],
        ),
        makeRecord(
          'dependabot[bot]',
          '49699333+dependabot[bot]@users.noreply.github.com',
          'chore: deps',
          ['docs/start/faq.md'],
        ),
        makeRecord(
          'github-actions[bot]',
          '41898282+github-actions[bot]@users.noreply.github.com',
          'chore: automated sync',
          ['docs/start/faq.md'],
        ),
        makeRecord(
          '匿名同学真实姓名',
          'secretstudent@stu.cwnu.edu.cn',
          'docs: anonymous community fix\n\nSCS-Contributor: anonymous',
          ['docs/start/faq.md'],
        ),
        makeRecord(
          'misconfigured@qq.com',
          'misconfigured@qq.com',
          'docs: author configured email as user.name',
          ['docs/events/icpc.md'],
        ),
      ].join('\n');

      const parsed = parseGitContributorsLog(fixtureLog);
      const serialized = JSON.stringify(Object.fromEntries(parsed));

      expect(serialized).not.toContain('@');
      expect(serialized).not.toContain('zhangsan@qq.com');
      expect(serialized).not.toContain('lisi@stu.cwnu.edu.cn');
      expect(serialized).not.toContain('secretstudent');
      expect(serialized).not.toContain('匿名同学真实姓名');
      expect(serialized).not.toContain('noreply.github.com');
      expect(serialized).not.toContain('dependabot');
      expect(serialized).not.toContain('github-actions');

      const faqContributors = parsed.get('start/faq.md') ?? [];
      expect(faqContributors).toEqual([
        { name: '张三' },
        { name: '李四' },
        { name: 'Octocat', githubLogin: 'octocat', githubId: '123456' },
        { name: 'Alice', githubLogin: 'alice' },
      ]);

      const icpcContributors = parsed.get('events/icpc.md') ?? [];
      expect(icpcContributors).toEqual([
        { name: 'Octocat', githubLogin: 'octocat', githubId: '123456' },
        { name: 'Alice', githubLogin: 'alice' },
        { name: 'misconfigured' },
      ]);

      // Also verify real repo git history output contains zero '@' characters
      const repoMap = loadStaticContributorsMap(repoRoot);
      expect(JSON.stringify(Object.fromEntries(repoMap))).not.toContain('@');
    });
  });

  describe('all mock fixtures pass @scswiki/shared Zod contract schemas', () => {
    it('validates 100% of auth, submissions, admin, leaderboard, and profile mock fixtures', () => {
      // 1. Auth fixtures
      assertValidSchema('mockStudentUser', sessionUserSchema, authFixtures.mockStudentUser);
      assertValidSchema('mockReviewerUser', sessionUserSchema, authFixtures.mockReviewerUser);
      assertValidSchema('mockAdminUser', sessionUserSchema, authFixtures.mockAdminUser);
      assertValidSchema(
        'mockStudentSession',
        sessionResponseSchema,
        authFixtures.mockStudentSession,
      );
      assertValidSchema(
        'mockReviewerSession',
        sessionResponseSchema,
        authFixtures.mockReviewerSession,
      );
      assertValidSchema('mockAdminSession', sessionResponseSchema, authFixtures.mockAdminSession);
      assertValidSchema(
        'mockAnonymousSession',
        sessionResponseSchema,
        authFixtures.mockAnonymousSession,
      );
      assertValidSchema(
        'mockAuthProviders',
        authProvidersResponseSchema,
        authFixtures.mockAuthProviders,
      );
      assertValidSchema(
        'mockEmailRequestResponse',
        emailRequestResponseSchema,
        authFixtures.mockEmailRequestResponse,
      );
      assertValidSchema(
        'mockEmailLoginResponse',
        emailLoginResponseSchema,
        authFixtures.mockEmailLoginResponse,
      );
      assertValidSchema(
        'mockEmailLoginResponse (union)',
        emailVerifyResponseSchema,
        authFixtures.mockEmailLoginResponse,
      );
      assertValidSchema(
        'mockStepUpResponse',
        stepUpResponseSchema,
        authFixtures.mockStepUpResponse,
      );
      for (const [idx, identity] of authFixtures.mockIdentitiesList.entries()) {
        assertValidSchema(`mockIdentitiesList[${idx}]`, identitySchema, identity);
      }
      for (const [idx, identity] of authFixtures.mockAdminIdentitiesList.entries()) {
        assertValidSchema(`mockAdminIdentitiesList[${idx}]`, identitySchema, identity);
      }
      assertValidSchema(
        'mockIdentitiesResponse',
        identitiesResponseSchema,
        authFixtures.mockIdentitiesResponse,
      );
      assertValidSchema(
        'mockOauthStartResponse',
        oauthStartResponseSchema,
        authFixtures.mockOauthStartResponse,
      );
      assertValidSchema('mockMergeResponse', mergeResponseSchema, authFixtures.mockMergeResponse);
      assertValidSchema(
        'mockSessionsResponse',
        sessionsResponseSchema,
        authFixtures.mockSessionsResponse,
      );
      assertValidSchema(
        'mockRevokeSessionsResponse',
        revokeSessionsResponseSchema,
        authFixtures.mockRevokeSessionsResponse,
      );
      assertValidSchema(
        'mockSetPasswordResponse',
        setPasswordResponseSchema,
        authFixtures.mockSetPasswordResponse,
      );
      assertValidSchema(
        'mockGitClaimsResponse',
        gitClaimsResponseSchema,
        authFixtures.mockGitClaimsResponse,
      );
      assertValidSchema(
        'mockGitAuthorsResponse',
        gitAuthorsResponseSchema,
        authFixtures.mockGitAuthorsResponse,
      );
      assertValidSchema(
        'mockCreateGitClaimResponse',
        createGitClaimResponseSchema,
        authFixtures.mockCreateGitClaimResponse,
      );

      // 2. Submissions & Attachments fixtures
      assertValidSchema(
        'mockAttachmentOsPdf',
        attachmentSchema,
        submissionFixtures.mockAttachmentOsPdf,
      );
      assertValidSchema(
        'mockAttachmentNetZip',
        attachmentSchema,
        submissionFixtures.mockAttachmentNetZip,
      );
      assertValidSchema(
        'mockAttachmentDmPdf',
        attachmentSchema,
        submissionFixtures.mockAttachmentDmPdf,
      );
      assertValidSchema(
        'mockCourseMaterialPayload',
        payloadSchemaByType.course_material,
        submissionFixtures.mockCourseMaterialPayload,
      );
      assertValidSchema(
        'mockPageRevisionPayload',
        payloadSchemaByType.page_revision,
        submissionFixtures.mockPageRevisionPayload,
      );
      assertValidSchema(
        'mockQuickFixPayload',
        payloadSchemaByType.quick_fix,
        submissionFixtures.mockQuickFixPayload,
      );
      assertValidSchema(
        'mockEventEntryPayload',
        payloadSchemaByType.event_entry,
        submissionFixtures.mockEventEntryPayload,
      );
      assertValidSchema(
        'mockFaqPayload',
        payloadSchemaByType.faq_guide,
        submissionFixtures.mockFaqPayload,
      );
      for (const detail of submissionFixtures.mockSubmissionsDetailList) {
        assertValidSchema(`submissionDetail:${detail.id}`, submissionResponseSchema, detail);
        assertValidSchema(
          `submissionPayload:${detail.id}`,
          payloadSchemaByType[detail.type],
          detail.payload,
        );
      }
      assertValidSchema(
        'mockSubmissionsListResponse',
        submissionsResponseSchema,
        submissionFixtures.mockSubmissionsListResponse,
      );
      assertValidSchema(
        'mockCreateAttachmentResponse',
        createAttachmentResponseSchema,
        submissionFixtures.mockCreateAttachmentResponse,
      );
      assertValidSchema(
        'mockAttachmentReadyResponse',
        attachmentResponseSchema,
        submissionFixtures.mockAttachmentReadyResponse,
      );

      // 3. Admin fixtures
      for (const item of adminFixtures.mockQueueItems) {
        assertValidSchema(`queueItem:${item.id}`, queueItemSchema, item);
      }
      assertValidSchema(
        'mockAdminQueueResponse',
        queueResponseSchema,
        adminFixtures.mockAdminQueueResponse,
      );
      assertValidSchema(
        'mockAdminSubmissionDetailOs',
        adminSubmissionResponseSchema,
        adminFixtures.mockAdminSubmissionDetailOs,
      );
      assertValidSchema(
        'mockAdminSubmissionDetailRevision',
        adminSubmissionResponseSchema,
        adminFixtures.mockAdminSubmissionDetailRevision,
      );
      assertValidSchema(
        'mockAdminSubmissionDetailQuickFix',
        adminSubmissionResponseSchema,
        adminFixtures.mockAdminSubmissionDetailQuickFix,
      );
      assertValidSchema(
        'mockAdminSubmissionDetailEvent',
        adminSubmissionResponseSchema,
        adminFixtures.mockAdminSubmissionDetailEvent,
      );
      assertValidSchema(
        'mockAdminSubmissionDetailNet',
        adminSubmissionResponseSchema,
        adminFixtures.mockAdminSubmissionDetailNet,
      );
      assertValidSchema(
        'mockAdminSubmissionDetailConflict',
        adminSubmissionResponseSchema,
        adminFixtures.mockAdminSubmissionDetailConflict,
      );
      for (const [id, detail] of Object.entries(adminFixtures.mockAdminSubmissionDetailsById)) {
        assertValidSchema(
          `mockAdminSubmissionDetailsById:${id}`,
          adminSubmissionResponseSchema,
          detail,
        );
      }
      assertValidSchema('mockClaimResponse', claimResponseSchema, adminFixtures.mockClaimResponse);
      assertValidSchema(
        'mockApproveResponse',
        approveResponseSchema,
        adminFixtures.mockApproveResponse,
      );
      assertValidSchema(
        'mockReviewDecisionResponse',
        reviewDecisionResponseSchema,
        adminFixtures.mockReviewDecisionResponse,
      );
      assertValidSchema(
        'mockReviewCommentResponse',
        reviewCommentResponseSchema,
        adminFixtures.mockReviewCommentResponse,
      );
      assertValidSchema(
        'mockAttachmentDownloadResponse',
        attachmentDownloadResponseSchema,
        adminFixtures.mockAttachmentDownloadResponse,
      );
      for (const job of adminFixtures.mockGitSyncJobs) {
        assertValidSchema(`gitSyncJob:${job.id}`, gitSyncJobSchema, job);
      }
      assertValidSchema(
        'mockGitSyncListResponse',
        gitSyncListResponseSchema,
        adminFixtures.mockGitSyncListResponse,
      );
      assertValidSchema(
        'mockGitSyncDetailResponse',
        gitSyncDetailResponseSchema,
        adminFixtures.mockGitSyncDetailResponse,
      );
      assertValidSchema(
        'mockGitSyncJobResponse',
        gitSyncJobResponseSchema,
        adminFixtures.mockGitSyncJobResponse,
      );
      for (const claim of adminFixtures.mockAdminGitClaims) {
        assertValidSchema(`adminGitClaim:${claim.id}`, adminGitClaimItemSchema, claim);
      }
      assertValidSchema(
        'mockAdminGitClaimsListResponse',
        adminGitClaimsListResponseSchema,
        adminFixtures.mockAdminGitClaimsListResponse,
      );
      assertValidSchema(
        'mockAdminGitClaimDecisionResponse',
        adminGitClaimDecisionResponseSchema,
        adminFixtures.mockAdminGitClaimDecisionResponse,
      );

      // 4. Leaderboard fixtures
      for (const entry of leaderboardFixtures.mockLeaderboardEntries) {
        assertValidSchema(`leaderboardEntry:${entry.user.handle}`, leaderboardEntrySchema, entry);
      }
      assertValidSchema(
        'mockSemesterLeaderboardResponse',
        leaderboardResponseSchema,
        leaderboardFixtures.mockSemesterLeaderboardResponse,
      );
      assertValidSchema(
        'mockAllTimeLeaderboardResponse',
        leaderboardResponseSchema,
        leaderboardFixtures.mockAllTimeLeaderboardResponse,
      );
      assertValidSchema(
        'mockEmptyLeaderboardResponse',
        leaderboardResponseSchema,
        leaderboardFixtures.mockEmptyLeaderboardResponse,
      );

      // 5. Profile fixtures
      assertValidSchema(
        'mockOwnProfileResponse',
        updateProfileResponseSchema,
        profileFixtures.mockOwnProfileResponse,
      );
      assertValidSchema(
        'mockPublicProfileResponse',
        publicProfileResponseSchema,
        profileFixtures.mockPublicProfileResponse,
      );
      for (const [handle, pub] of Object.entries(profileFixtures.mockPublicProfilesByHandle)) {
        assertValidSchema(`publicProfile:${handle}`, publicProfileResponseSchema, pub);
      }
      for (const ledger of profileFixtures.mockLedgerEntries) {
        assertValidSchema(`ledgerEntry:${ledger.id}`, ledgerEntrySchema, ledger);
      }
      assertValidSchema(
        'mockContributionsResponse',
        contributionsResponseSchema,
        profileFixtures.mockContributionsResponse,
      );
      assertValidSchema(
        'mockNotificationsResponse',
        notificationsResponseSchema,
        profileFixtures.mockNotificationsResponse,
      );
      assertValidSchema(
        'mockBindCodeResponse',
        createBindCodeResponseSchema,
        profileFixtures.mockBindCodeResponse,
      );
      expect(profileFixtures.mockBindCodeResponse.command).toBe(
        `/bind ${profileFixtures.mockBindCodeResponse.code}`,
      );
      assertValidSchema(
        'mockQqBindingsResponse',
        qqBindingsResponseSchema,
        profileFixtures.mockQqBindingsResponse,
      );
      assertValidSchema(
        'mockPageContributorsResponse',
        pageContributorsResponseSchema,
        profileFixtures.mockPageContributorsResponse,
      );

      // 6. Device & Access Token fixtures (§4.6)
      assertValidSchema(
        'mockDeviceInspectValid',
        deviceInspectResponseSchema,
        tokenFixtures.mockDeviceInspectValid,
      );
      assertValidSchema(
        'mockDeviceInspectCrossNetwork',
        deviceInspectResponseSchema,
        tokenFixtures.mockDeviceInspectCrossNetwork,
      );
      assertValidSchema(
        'mockDeviceInspectReadOnly',
        deviceInspectResponseSchema,
        tokenFixtures.mockDeviceInspectReadOnly,
      );
      for (const [idx, tok] of tokenFixtures.mockAccessTokensList.entries()) {
        assertValidSchema(`mockAccessTokensList[${idx}]`, accessTokenSchema, tok);
      }
      assertValidSchema(
        'mockTokensResponse',
        tokensResponseSchema,
        tokenFixtures.mockTokensResponse,
      );
      assertValidSchema(
        'mockSamplePlaintextToken',
        plaintextTokenSchema,
        tokenFixtures.mockSamplePlaintextToken,
      );
      assertValidSchema(
        'mockCreateTokenResponse',
        createTokenResponseSchema,
        tokenFixtures.mockCreateTokenResponse,
      );
    });
  });
});
