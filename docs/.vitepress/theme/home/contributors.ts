import { onMounted, readonly, shallowRef, type Ref } from 'vue';
import { withBase } from 'vitepress';
import { apiAvailable } from '../api/base';

export const contributorsUrl =
  'https://github.com/CWNU-Open-Source-Community/SCSWiki/graphs/contributors';

export type HomeContributor = {
  key: string;
  name: string;
  href: string;
  avatarUrl?: string;
  points?: number;
  external: boolean;
};

type RawGithubContributor = {
  login: string;
  html_url: string;
  avatar_url?: string;
};

const people = shallowRef<HomeContributor[]>([]);
const isLedger = shallowRef(false);
let loading = false;
let initialized = false;

export function useContributors(): {
  people: Readonly<Ref<HomeContributor[]>>;
  isLedger: Readonly<Ref<boolean>>;
} {
  onMounted(async () => {
    if (loading || initialized) return;
    loading = true;
    try {
      try {
        const response = await fetch(withBase('/contributors.json'));
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const list: RawGithubContributor[] = await response.json();
        people.value = list
          .filter((person) => person.login && person.html_url)
          .map((person) => ({
            key: `gh:${person.login}`,
            name: person.login,
            href: person.html_url,
            avatarUrl: person.avatar_url,
            external: true,
          }));
        isLedger.value = false;
      } catch (error) {
        console.warn('贡献者名单加载失败', error);
      }

      if (apiAvailable) {
        try {
          const [{ useApi }, { leaderboardResponseSchema }, { ROUTES }] = await Promise.all([
            import('../api/client'),
            import('@scswiki/shared/contracts/leaderboard'),
            import('@scswiki/shared/routes'),
          ]);
          const res = await useApi().request(ROUTES.leaderboard, {
            method: 'GET',
            query: { scope: 'semester', limit: 8 },
            timeoutMs: 2_500,
            schema: leaderboardResponseSchema,
          });
          if (res.items.length >= 3) {
            people.value = res.items.slice(0, 8).map((entry) => ({
              key: `u:${entry.user.handle}`,
              name: entry.user.displayName,
              href: withBase(`/contributors/?u=${encodeURIComponent(entry.user.handle)}`),
              avatarUrl: entry.user.avatarUrl ?? undefined,
              points: entry.points,
              external: false,
            }));
            isLedger.value = true;
          }
        } catch (error) {
          console.warn('贡献榜名单加载失败', error);
        }
      }
    } finally {
      loading = false;
      initialized = true;
    }
  });

  return {
    people: readonly(people) as Readonly<Ref<HomeContributor[]>>,
    isLedger: readonly(isLedger),
  };
}
