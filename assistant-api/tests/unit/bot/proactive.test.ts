import { randomUUID } from 'node:crypto';
import { assertQqSafe } from '@scswiki/shared';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { announcement, digestCard } from '../../../src/bot/proactive-card';
import {
  sendQqProactiveGroup,
  sendQqSmart,
  resetQqDeliveryState,
} from '../../../src/integrations/qq-official';
import { digestWindow } from '../../../src/worker/digest';
import { appReleaseUpdate } from '../../../src/worker/digest-app';

afterEach(() => {
  vi.restoreAllMocks();
  resetQqDeliveryState();
});

describe('Shanghai daily digest window', () => {
  it.each([
    ['2026-12-31T16:01:00Z', false, false],
    ['2027-01-01T00:59:59Z', false, false],
    ['2027-01-01T01:00:00Z', true, true],
    ['2027-01-01T01:59:59Z', true, true],
    ['2027-01-01T02:00:00Z', false, true],
    ['2027-01-01T07:45:00Z', false, true],
  ] as const)('%s', (utc, inWindow, pastStart) => {
    expect(digestWindow(new Date(utc))).toEqual({ date: '2027-01-01', inWindow, pastStart });
  });
});

describe('mobile app release comparison', () => {
  const manifest = (version: string, buildNumber: number) =>
    `export const MOBILE_APP_RELEASE_MANIFEST: MobileAppReleaseManifest = {
       version: '${version}', buildNumber: ${buildNumber}, releaseNotes: ['新功能', '优化预览'],
     };`;
  const base = manifest('1.0.1', 2);

  it.each([
    ['1.1.0', 3, true],
    ['1.0.1', 3, true],
    ['1.1.0', 2, true],
    ['1.0.1', 2, false],
    ['1.1.0', 1, false],
  ] as const)('compares v%s build %i to the cursor', (version, buildNumber, announce) => {
    expect(appReleaseUpdate(base, manifest(version, buildNumber))).toEqual(
      announce ? { version, buildNumber, notes: ['新功能', '优化预览'] } : undefined,
    );
  });

  it('reads literal fields only, ignoring comments, unrelated objects and formatting', () => {
    const formatted = `
      // version: '9.9.9', buildNumber: 99
      const other = { version: '9.9.9', buildNumber: 99 };
      export const MOBILE_APP_RELEASE_MANIFEST = ({
        "buildNumber": /* 99 */ 2, android: other,
        "releaseNotes": ["优化 PDF, 预览", '修复 ] 与 \\' 引号',] as const,
        version: "1.0.1"
      } as const) satisfies MobileAppReleaseManifest;
      throw new Error('do not execute content');
    `;
    expect(appReleaseUpdate(undefined, formatted)).toEqual({
      version: '1.0.1',
      buildNumber: 2,
      notes: ['优化 PDF, 预览', "修复 ] 与 ' 引号"],
    });
    expect(appReleaseUpdate(base, formatted)).toBeUndefined();
    const computed = base.replace('buildNumber: 2', 'buildNumber: compute()');
    expect(appReleaseUpdate(computed, base)).toBeUndefined();
    expect(appReleaseUpdate(base, computed)).toBeUndefined();
  });
});

const preset = announcement({ preset: 'mobile_app_v1', idempotencyKey: 'launch' });
function responses(codes: number[]) {
  const bodies: Record<string, unknown>[] = [];
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    if (String(input).endsWith('/app/getAppAccessToken'))
      return Response.json({ access_token: 'token', expires_in: 7200 });
    expect(input).toBe('https://api.bot.qq.com/v2/groups/group%2Ftest/messages');
    bodies.push(JSON.parse(String(init?.body)));
    const code = codes.shift();
    if (code === undefined) throw new Error('unexpected send');
    return Response.json({ code }, { status: code ? 400 : 200 });
  });
  return bodies;
}

describe('proactive QQ delivery', () => {
  it('keeps an app-only card compact with or without release notes', () => {
    for (const notes of [[], ['新增收藏', '优化预览', '第三条']]) {
      const card = digestCard([], {
        count: 0,
        titles: [],
        appRelease: { version: '1.1.0', buildNumber: 3, notes },
      });
      expect(card.markdownSafe).toMatch(
        /^### .+\n\n• \*\*📱 客户端更新\*\*：SCSWiki 手机版 v1\.1\.0（/u,
      );
      expect(card.markdownSafe).toContain(
        notes.length ? '新增收藏，优化预览，打开 App 自动检测升级）' : '（打开 App 自动检测升级）',
      );
      expect(card.markdownSafe).not.toMatch(/第三条|指南更新|新增资料/);
      expect(card.plainSafe).toContain('📱 客户端更新：SCSWiki 手机版 v1.1.0');
    }
  });

  it('keeps a mixed release, PDF and guide digest safe through QQ link and plain fallbacks', async () => {
    const card = digestCard(
      [{ category: '新增资料', title: '操作系统 · 期末试卷 PDF', author: '某同学' }],
      {
        count: 1,
        titles: ['选课指南'],
        appRelease: {
          version: '1.1.0',
          buildNumber: 3,
          notes: [
            '新增[收藏](https://bad.example)\n<@everyone> *** data:',
            '优化 bad.example ' + '预览'.repeat(100),
            '第三条',
          ],
        },
      },
    );
    for (const text of [card.markdownWithLinks, card.markdownSafe, card.plainSafe]) {
      expect(text).toContain('新增收藏');
      expect(text).toContain('期末试卷 PDF');
      expect(text).toContain('选课指南');
      expect(text).toContain('打开 App 自动检测升级');
      expect(text).not.toMatch(/@everyone|bad\.example|第三条|\*\*\*/);
      expect(text.length).toBeLessThan(500);
    }
    expect(card.markdownSafe.match(/  \n• /gu)).toHaveLength(2);
    const bodies = responses([304003, 304036, 0]);
    const result = await sendQqProactiveGroup(randomUUID(), 'secret', 'group/test', card);
    expect(result.tier).toBe('plain_safe');
    expect(bodies[1]).toMatchObject({ markdown: { content: card.markdownSafe } });
    expect(bodies[2]).toMatchObject({ content: card.plainSafe });
    assertQqSafe(bodies.slice(1));
  });

  it('keeps the release and capped daily digest compact, command-only and link-safe', () => {
    const digest = digestCard(
      Array.from({ length: 90 }, () => ({
        category: '新增资料',
        title: '<@everyone> [广告](https://a.test) ***\n' + '讲义'.repeat(100),
        author: '某同学',
      })),
      { count: 8, titles: ['转专业'] },
    );
    expect(preset.markdownWithLinks).toContain('### 📱 SCSWiki 手机版 App 正式上线');
    expect(preset.markdownWithLinks).toContain('142 篇');
    expect(preset.markdownWithLinks).toContain('27 MB');
    expect(digest.markdownWithLinks).toContain('等 90 项');
    expect(digest.markdownWithLinks).not.toMatch(/@everyone|a\.test/);
    expect(digest.markdownWithLinks.length).toBeLessThan(500);
    for (const payload of [preset, digest]) {
      expect(payload.markdownWithLinks).toMatch(/^### .+\n\n• .+  \n• /u);
      expect(payload.markdownWithLinks).not.toMatch(/\n- |\*\*\*/);
      expect(payload.markdownWithLinks).toContain('https://scswiki.com');
      expect(payload.markdownSafe).toContain('scswiki 点 com');
      expect(payload.plainSafe).not.toMatch(/###|\*\*/);
      assertQqSafe({
        md: payload.markdownSafe,
        plain: payload.plainSafe,
        kb: payload.keyboardCommandsOnly,
      });
      const [row] = payload.keyboardWithLinks.content.rows;
      expect(row.buttons.map((b) => b.render_data.label)).toEqual([
        '📚查资料',
        payload === preset ? '🧭查指南' : '🏆看排行',
      ]);
      expect(row.buttons.every((b) => [...b.render_data.label].length <= 4)).toBe(true);
    }
  });

  it.each([
    [[], 'markdown_links_kb'],
    [[304037], 'markdown_links'],
    [[304003], 'markdown_safe_kb'],
    [[40034103, 304037], 'markdown_safe'],
    [[304037, 304003, 304036], 'plain_safe'],
  ] as const)('handles %j without reply metadata', async (errors, tier) => {
    const bodies = responses([...errors, 0]);
    const result = await sendQqProactiveGroup(randomUUID(), 'secret', 'group/test', preset);
    expect(result.tier).toBe(tier);
    expect(result.fallbackCode).toBe(errors.at(-1));
    expect(result.code).toBe(0);
    expect(bodies).toHaveLength(errors.length + 1);
    for (const body of bodies) {
      for (const field of ['msg_id', 'event_id', 'msg_seq', 'message_reference'])
        expect(body).not.toHaveProperty(field);
    }
    const last = bodies.at(-1)!;
    if (tier.includes('safe')) assertQqSafe(last);
    expect(last.msg_type).toBe(tier === 'plain_safe' ? 0 : 2);
    expect('keyboard' in last).toBe(tier.endsWith('_kb'));
  });

  it('checks the deadline again between blocked links and a fallback POST', async () => {
    const bodies = responses([304003, 0]);
    await expect(
      sendQqProactiveGroup(randomUUID(), 'secret', 'group/test', preset, () => bodies.length === 0),
    ).rejects.toThrow();
    expect(bodies).toHaveLength(1);
  });

  it('ignores a stray REFIDX, and never retries ambiguous or global failures', async () => {
    const bodies = responses([40034105]);
    const appId = randomUUID();
    const dest = { kind: 'groups' as const, id: 'group/test', messageRefId: 'REFIDX_abcd' };
    expect((await sendQqSmart(appId, 'secret', dest, preset)).code).toBe(40034105);
    expect(bodies[0]).not.toHaveProperty('message_reference');
    await expect(sendQqSmart(appId, 'secret', dest, preset)).rejects.toThrow('unexpected send');
    expect(bodies).toHaveLength(2);
  });
});
