import { guidePages } from '../.vitepress/theme/home/routes';

export default {
  paths: () => guidePages.map((params) => ({ params })),
};
