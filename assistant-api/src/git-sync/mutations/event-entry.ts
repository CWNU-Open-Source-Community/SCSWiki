import { mdInline, pagePathOf, type PayloadOf } from '@scswiki/shared';
import matter from 'gray-matter';
import { eventSchema } from '../../../../docs/.vitepress/event-schema';
import {
  MutationError,
  approvedDate,
  assertNewPage,
  addCode,
  type ApprovedSubmission,
  type RepoReader,
} from '../render';

const navigation = ['探索活动', '收录研究与名称核验', '推荐活动与补充经验', '竞赛学习指南'];
export async function eventEntry(
  s: ApprovedSubmission,
  p: PayloadOf<'event_entry'>,
  repo: RepoReader,
  path: string,
) {
  await assertNewPage(repo, path, p.slug);
  if (navigation.includes(p.title)) throw new MutationError('target_exists');
  let order = 0;
  for (const file of await repo.list('docs/events/')) {
    if (!file.endsWith('.md')) continue;
    const { data } = matter((await repo.read(file)) ?? '');
    if (data.title === p.title) throw new MutationError('target_exists');
    if (data.event) order = Math.max(order, Number(data.event.order) || 0);
  }
  const {
    kind,
    scope,
    aliases,
    topic,
    eyebrow,
    tags,
    beginner,
    schedule,
    officialUrl,
    overview,
    artworkSymbol,
    ...times
  } = p.event;
  const event = {
    kind,
    scope,
    aliases,
    topic,
    eyebrow,
    cover: { 学科竞赛: 'code', 开源活动: 'summer', 社区共建: 'wiki' }[kind],
    tags,
    beginner,
    schedule,
    order: order + 1,
    checked: approvedDate(s),
    reviewRequired: true,
    ...times,
    ...(officialUrl ? { officialUrl } : {}),
    overview,
    artwork: {
      alt: topic + '主题图示',
      kind: 'theme',
      source: '图示由本站绘制，不是官方标识。',
      surface: 'light',
      symbol: artworkSymbol,
    },
  };
  if (!eventSchema.safeParse(event).success)
    throw new MutationError('validation_failed', 'event_schema');
  const content = matter.stringify(
    `
# ${mdInline(p.title)}

${mdInline(p.description)}

主办方：${mdInline(p.organizer)}

<EventDetails />

${p.body}

## 当届信息与资料核对

本页由同学投稿，目前为待核验条目。资格、时间和费用以主办方当届通知为准。

## 参考资料名称

${p.references.map((name) => '- ' + mdInline(name)).join('\n')}

<ContentMeta />
`,
    {
      title: p.title,
      description: p.description,
      category: 'competitions',
      audience: ['本科生'],
      content_type: 'experience',
      status: 'needs-review',
      maintainers: ['SCSWiki 维护组'],
      sources: [],
      event,
    },
  );
  return [
    { path, content },
    await addCode(repo, {
      code: 'E-' + p.slug.toUpperCase(),
      path: pagePathOf(p),
      title: p.title,
      breadcrumb: 'SCSWiki 活动与竞赛 → ' + p.title,
    }),
  ];
}
