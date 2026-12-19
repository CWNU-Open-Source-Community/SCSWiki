export type SiteLink = {
  href: string;
  title: string;
  keywords?: string;
};

export type SiteSection = {
  id: string;
  title: string;
  activeMatch: string;
  links: SiteLink[];
};

export const siteSections: SiteSection[] = [
  {
    id: 'courses',
    title: '课程资料',
    activeMatch: '^/(study|course|materials)/',
    links: [
      {
        title: '通识选课',
        href: '/course/xk#elective-course-title',
        keywords: '通识选课 通识课选课 查选修课 查通识课 开课查询 公选课',
      },
      {
        title: '培养方案',
        href: '/course/',
        keywords: '学分 培养计划',
      },
      {
        title: '全部课程资料',
        href: '/materials/',
        keywords: '资料库',
      },
      {
        title: '专业学习',
        href: '/study/',
        keywords: '教材 课程介绍',
      },
    ],
  },
  {
    id: 'campus',
    title: '校园生活',
    activeMatch: '^/(start/(?!payment|financial-aid)|campus/|organization/xsst)',
    links: [
      {
        title: '新生指南',
        href: '/start/',
        keywords: '开学准备 新生指南 入学 报到流程',
      },
      {
        title: '网上迎新',
        href: '/start/online-registration',
        keywords: '易班 报名 报到',
      },
      {
        title: '行署校区地图',
        href: '/start/xingshu-campus-map',
        keywords: '校园地图 校区地图 行署地图 3D地图 校园导航',
      },
      {
        title: '作息时间',
        href: '/start/sh',
        keywords: '上课时间 作息表 下课时间 时间表',
      },
      {
        title: '住宿清单',
        href: '/start/accommodation',
        keywords: '寝室 宿舍 卧具',
      },
      {
        title: '学生社团',
        href: '/organization/xsst',
        keywords: '社团',
      },
      {
        title: '新生问答',
        href: '/start/faq',
      },
      {
        title: '校园生活总览',
        href: '/campus/',
      },
    ],
  },
  {
    id: 'services',
    title: '办事指南',
    activeMatch: '^/(services/(?!postgraduate)|party/|start/(payment|financial-aid))',
    links: [
      {
        title: '转专业',
        href: '/services/transfer-major',
        keywords: '转专业条件',
      },
      {
        title: '学杂费缴费',
        href: '/start/payment',
        keywords: '交学费 缴学费',
      },
      {
        title: '学生资助',
        href: '/start/financial-aid',
        keywords: '助学贷款',
      },
      {
        title: '奖助学金',
        href: '/services/scholarship',
        keywords: '奖学金 助学金',
      },
      {
        title: '党团事务',
        href: '/party/',
      },
      {
        title: '办事指南总览',
        href: '/services/',
      },
    ],
  },
  {
    id: 'research',
    title: '竞赛科研',
    activeMatch: '^/(events|competitions|development|research)/',
    links: [
      {
        title: '活动与竞赛',
        href: '/events/#explore',
        keywords: '找比赛 比赛 报名 学科竞赛',
      },
      {
        title: '算法竞赛入门',
        href: '/competitions/algorithm',
        keywords: '备赛 ACM',
      },
      {
        title: 'Git 入门',
        href: '/development/git-basics',
        keywords: '版本管理',
      },
      {
        title: 'Linux 入门',
        href: '/development/linux-basics',
        keywords: '终端',
      },
      {
        title: '科研团队',
        href: '/research/platforms',
        keywords: '科研平台',
      },
      {
        title: '学科竞赛',
        href: '/competitions/',
      },
      {
        title: '开发与工具',
        href: '/development/',
      },
      {
        title: '科研与项目',
        href: '/research/',
      },
    ],
  },
  {
    id: 'career',
    title: '升学就业',
    activeMatch: '^/(career/|services/postgraduate)',
    links: [
      {
        title: '考研准备',
        href: '/career/postgraduate-exam',
        keywords: '研究生',
      },
      {
        title: '推免申请',
        href: '/services/postgraduate',
        keywords: '保研',
      },
      {
        title: '本院硕士招生',
        href: '/career/cwnu-cs-master',
        keywords: '研究生招生',
      },
      {
        title: '求职准备',
        href: '/career/#通用准备方向',
        keywords: '就业 简历 实习',
      },
      {
        title: '升学与就业总览',
        href: '/career/',
      },
    ],
  },
  {
    id: 'faculty',
    title: '学院师资',
    activeMatch: '^/(organization/(?!xsst)|teacher/)',
    links: [
      {
        title: '教师查询',
        href: '/teacher/',
        keywords: '找老师 师资',
      },
      {
        title: '办公室位置',
        href: '/organization/lab',
        keywords: '实验室位置',
      },
      {
        title: '行政与实验室教师',
        href: '/teacher/sys',
        keywords: '行政老师 实验室老师',
      },
      {
        title: '学院概况与组织',
        href: '/organization/',
      },
    ],
  },
];

export const aboutSection: SiteSection = {
  id: 'about',
  title: '关于本站',
  activeMatch: '^/(about|faq|sponsor)/',
  links: [
    { href: '/about/', title: '项目介绍' },
    { href: '/about/trust', title: '可信度与内容边界' },
    { href: '/about/contribute', title: '参与贡献' },
    { href: '/faq/', title: '帮助与纠错' },
    { href: '/sponsor/', title: '赞助鸣谢' },
  ],
};

export const shortcuts = [
  { icon: 'books', title: '课程资料', href: '#courses' },
  { icon: 'list', title: '通识选课', href: '/course/xk#elective-course-title' },
  { icon: 'clock', title: '作息时间', href: '/start/sh' },
  { icon: 'map', title: '校园地图', href: '/start/xingshu-campus-map' },
  { icon: 'switch', title: '转专业', href: '/services/transfer-major' },
  { icon: 'cap', title: '新生指南', href: '/start/' },
];
