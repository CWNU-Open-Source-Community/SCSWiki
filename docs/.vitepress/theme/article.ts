import { courseMaterials } from '../materials';
import { data as events } from '../events.data';
import { aboutSection, siteSections, type SiteLink } from '../site-map';

// A document with its own interactive visual keeps that visual in the foreground.
const illustrations: Record<string, string> = {
  'start/accommodation.md': 'bed',
  'start/sh.md': 'clock',
  'start/international-exchange.md': 'compass',
  'start/online-registration.md': 'laptop',
  'start/programming-languages.md': 'laptop',
  'start/records-and-household.md': 'folder',
  'start/arrival-safety.md': 'compass',
  'campus/network.md': 'laptop',
};

export function readerArt(path: string, section?: string) {
  if (
    !section ||
    /^(events|materials)\//.test(path) ||
    ['start/xingshu-campus-map.md', 'development/ai.md', 'course/xk.md'].includes(path)
  )
    return;
  if (illustrations[path]) return illustrations[path];
  if (path.startsWith('development/')) return 'laptop';
  if (path.startsWith('study/')) return 'study';
  if (path.startsWith('party/') || path.startsWith('course/')) return 'folder';
  return section;
}

const destinations: SiteLink[] = [
  ...siteSections.flatMap((section) => section.links),
  ...aboutSection.links,
  { href: '/study/cpp-basics', title: 'C/C++ 入门', note: '编译、内存与算法实现' },
  { href: '/about/usage', title: '使用说明', note: '查找内容和查看页面来源' },
  { href: '/about/privacy-boundary', title: '隐私与内容边界', note: '哪些信息不应公开' },
  { href: '/faq/content-correction', title: '内容纠错说明', note: '报告错误、失效链接和过期信息' },
  {
    href: '/start/programming-languages',
    title: '程序设计语言导览',
    note: '语言特点、应用场景与代码示例',
  },
  { href: '/development/ai', title: 'AI 赋能开发', note: '在线阅读 Vibe Coding 介绍' },
  {
    href: '/materials/algorithm-design',
    title: '算法分析与设计资料',
    note: '期末试卷、练习卷和参考答案',
  },
  {
    href: '/services/excellent-teacher',
    title: '信息科技卓越教师班',
    note: '选拔条件、考核规则与培养特色',
  },
  { href: '/course/jk', title: '计算机科学与技术（师范）', note: '培养方案、课程模块与学期安排' },
  { href: '/campus/network', title: '校园网络使用指南', note: '查看当前核验进度' },
];

// Keep the document's own directory in the main column. These routes lead beyond it.
export const directories: Record<string, string[]> = {
  'study/index.md': ['/materials/', '/course/', '/course/xk', '/start/programming-languages'],
  'course/index.md': ['/course/xk', '/study/', '/materials/', '/teacher/'],
  'teacher/index.md': [
    '/organization/lab',
    '/organization/',
    '/research/platforms',
    '/career/cwnu-cs-master',
  ],
  'services/index.md': ['/start/payment', '/start/financial-aid', '/party/', '/career/'],
  'development/index.md': [
    '/start/programming-languages',
    '/study/',
    '/events/',
    '/about/contribute',
  ],
  'career/index.md': ['/teacher/', '/research/platforms', '/events/', '/about/privacy-boundary'],
  'about/index.md': [
    '/about/usage',
    '/about/trust',
    '/about/contribute',
    '/about/privacy-boundary',
    '/faq/',
    '/sponsor/',
  ],
  'campus/index.md': ['/start/sh', '/campus/network', '/organization/xsst', '/start/faq'],
  'faq/index.md': [
    '/about/usage',
    '/about/trust',
    '/about/contribute',
    '/about/privacy-boundary',
    '/start/faq',
  ],
};

const studyCourses: Record<string, keyof typeof courseMaterials> = {
  c: 'c',
  'web-frontend': 'web-frontend',
  'advanced-mathematics': 'advanced-math',
  'linear-algebra': 'linear-algebra',
  ls: 'discrete-mathematics',
  jc: 'computer-os',
  jw: 'computer-network',
  jz: 'computer-organization',
};

const related: Record<string, string[]> = {
  study: ['/materials/', '/course/', '/start/programming-languages'],
  teacher: ['/organization/lab', '/organization/', '/research/platforms'],
  'study/ds.md': ['/materials/algorithm-design', '/competitions/algorithm', '/study/cpp-basics'],
  'competitions/normal.md': ['/course/jk', '/services/excellent-teacher', '/start/faq'],
  competitions: ['/organization/xsst', '/development/git-basics', '/study/', '/research/'],
  development: ['/start/programming-languages', '/events/', '/about/contribute'],
  about: ['/faq/content-correction', '/sponsor/'],
  faq: ['/about/contribute', '/about/trust', '/about/privacy-boundary'],
  campus: ['/start/', '/start/xingshu-campus-map', '/start/sh', '/start/faq'],
  research: ['/teacher/', '/career/cwnu-cs-master', '/events/'],
  'development/agent.md': [
    '/development/git-basics',
    '/start/programming-languages',
    '/about/privacy-boundary',
  ],
  'development/tradition.md': [
    '/development/linux-basics',
    '/study/cpp-basics',
    '/start/programming-languages',
  ],
  'teacher/ggk.md': ['/course/', '/materials/', '/start/sh'],
  'services/health-class.md': ['/course/xk', '/course/', '/faq/content-correction'],
};

const competitionTopics: Record<string, string[]> = {
  'competitions/algorithm.md': ['程序设计'],
  'competitions/software.md': ['软件开发', '系统开发'],
  'competitions/electronic.md': ['机器人与硬件'],
  'competitions/robot.md': ['机器人与硬件'],
  'competitions/math.md': ['数学建模'],
  'competitions/cxcy.md': ['创新创业'],
};

const notes: Record<string, string> = {
  '/course/': '查看各专业的课程和学期安排',
  '/course/xk': '按课程名、授课类型和校区筛选',
  '/materials/': '按课程查找笔记、试卷和实验资料',
  '/study/': '教材信息和学习建议',
};

function articleLinks(path: string) {
  const [folder, file = ''] = path.split('/');
  const targets = directories[path] ?? related[path] ?? related[folder] ?? [];
  const links: SiteLink[] = targets.flatMap((target) => {
    const entry =
      destinations.find(({ href }) => href === target) ??
      destinations.find(({ href }) => href.split('#')[0] === target);
    return entry ? [{ ...entry, note: entry.note ?? notes[target] }] : [];
  });
  const material = folder === 'study' && studyCourses[file.replace(/\.md$/, '')];
  if (material) {
    const course = courseMaterials[material];
    const groups = course.categories.filter((group) => group.resources.length);
    links.unshift({
      title: course.title + '资料',
      href: '/materials/' + material,
      note: groups.map((group) => group.title).join('、'),
    });
  }
  return links;
}

// Use the original catalogues for short pages that have no article yet.
export function articleFiles(path: string) {
  const name = path.match(/^study\/(jc|jw|jz|ls)\.md$/)?.[1];
  if (!name) return [];
  const course = courseMaterials[studyCourses[name]];
  return course.categories.flatMap((group) =>
    group.resources.flatMap((resource) =>
      resource.files.map((file) => ({
        href: file.href,
        title: resource.files.length === 1 ? resource.title : file.title,
        format: file.format,
      })),
    ),
  );
}

function articleEvents(path: string) {
  const topics = competitionTopics[path];
  if (!topics) return [];
  return events.filter((event) => event.kind === '学科竞赛' && topics.includes(event.topic ?? ''));
}

type ReadingGroup = { title: string; links: SiteLink[] };

const chapters: Record<string, ReadingGroup[]> = {
  'campus/index.md': [
    {
      title: '入校准备',
      links: [
        {
          title: '报到前准备清单',
          href: '/start/#报到前准备清单',
          note: '网上迎新、档案、缴费与资助',
        },
        {
          title: '自带卧具建议尺寸',
          href: '/start/accommodation#自带卧具建议尺寸',
          note: '核对被套、床单和枕套规格',
        },
        { title: '军训服装', href: '/start/accommodation#军训服装', note: '查看自愿购买说明' },
        {
          title: '2025 级新生军训手册',
          href: '/start/jx#_2025-级新生军训手册',
          note: '历史资料，仅供参考',
        },
      ],
    },
  ],
  'faq/index.md': [
    {
      title: '新生常问',
      links: [
        { title: '有早晚自习吗？', href: '/start/faq#_1-是否有早晚自习' },
        { title: '一定要购买校园卡吗？', href: '/start/faq#_3-是否一定要购买校园卡' },
        { title: '宿舍环境如何？', href: '/start/faq#_14-宿舍环境如何' },
        { title: '怎么选购笔记本电脑？', href: '/start/faq#_13-怎么选购笔记本电脑' },
      ],
    },
  ],
  'teacher/ggk.md': [
    {
      title: '通识选课',
      links: [
        {
          title: '选课前要确认什么',
          href: '/course/xk#选课前要确认什么',
          note: '培养方案、课程代码与学分',
        },
        {
          title: '通识选修课查询',
          href: '/course/xk#elective-course-title',
          note: '按课程名、授课类型和校区筛选',
        },
        {
          title: '选课后要核对什么',
          href: '/course/xk#选课后要核对什么',
          note: '名单、开课人数和课表',
        },
        { title: '选课遇到问题', href: '/course/xk#遇到问题', note: '查看问题反馈渠道与时限' },
      ],
    },
    {
      title: '各专业通识教育课',
      links: [
        { title: '计算机科学与技术（师范）', href: '/course/jk#通识教育课' },
        { title: '软件工程', href: '/course/rg#通识教育课' },
        { title: '网络空间安全', href: '/course/wa#通识教育课' },
      ],
    },
  ],
  'development/agent.md': [
    {
      title: 'Vibe Coding 在线阅读',
      links: [
        {
          title: '序章',
          href: '/development/ai#vibe-coding-介绍-·-序章',
          note: 'Transformer、代码生成与 Agent',
        },
        {
          title: '装上你的第一个 Agent',
          href: '/development/ai#vibe-coding-介绍-·-装上你的第一个agent',
          note: '安装与配置',
        },
      ],
    },
  ],
  'development/tradition.md': [
    {
      title: '从第一次提交开始',
      links: [
        {
          title: '安装 Git',
          href: '/development/git-basics#安装-git',
          note: 'Windows、macOS 与 Linux',
        },
        { title: '完成第一次本地提交', href: '/development/git-basics#完成第一次本地提交' },
        { title: '使用分支', href: '/development/git-basics#使用分支' },
        { title: '撤销与恢复', href: '/development/git-basics#撤销与恢复' },
      ],
    },
  ],
};

export function articleGroups(path: string, inSidebar: boolean) {
  const groups: ReadingGroup[] = [];
  if (!inSidebar) {
    groups.push(...(chapters[path] ?? []));
    const links = articleEvents(path).map(({ title, url, description }) => ({
      title,
      href: url,
      note: description,
    }));
    if (links.length) groups.push({ title: '相关竞赛', links });
  }
  if (inSidebar || !directories[path]) {
    const links = articleLinks(path);
    if (links.length) groups.push({ title: '延伸阅读', links });
  }
  return groups;
}
