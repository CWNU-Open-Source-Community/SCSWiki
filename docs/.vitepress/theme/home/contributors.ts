import { onMounted, shallowRef } from 'vue';
import { withBase } from 'vitepress';

export const contributorsUrl =
  'https://github.com/CWNU-Open-Source-Community/SCSWiki/graphs/contributors';

type Contributor = { login: string; html_url: string; avatar_url?: string };
const contributors = shallowRef<Contributor[]>([]);
let loading = false;

export function useContributors() {
  onMounted(async () => {
    if (loading || contributors.value.length) return;
    loading = true;
    try {
      const response = await fetch(withBase('/contributors.json'));
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const list: Contributor[] = await response.json();
      contributors.value = list.filter((person) => person.login && person.html_url);
    } catch (error) {
      console.warn('贡献者名单加载失败', error);
    } finally {
      loading = false;
    }
  });
  return contributors;
}
