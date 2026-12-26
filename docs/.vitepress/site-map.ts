export function sectionHref(id: string, courseId?: string) {
  return '/guide/' + id + (courseId ? '/' + courseId : '');
}

export type SiteLink = {
  href: string;
  title: string;
  keywords?: string;
  note?: string;
  icon?: string;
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
        note: '材料清单与入学手续',
        icon: 'cap',
        keywords: '开学准备 新生指南 入学 报到流程',
      },
      {
        title: '网上迎新',
        href: '/start/online-registration',
        note: '易班认证、智慧迎新与入学教育',
        icon: 'screen',
        keywords: '易班 报名 报到',
      },
      {
        title: '行署校区地图',
        href: '/start/xingshu-campus-map',
        note: '查找教学楼与校园地标',
        icon: 'map',
        keywords: '校园地图 校区地图 行署地图 3D地图 校园导航',
      },
      {
        title: '作息时间',
        href: '/start/sh',
        note: '夏季、冬季上课与休息时间',
        icon: 'clock',
        keywords: '上课时间 作息表 下课时间 时间表',
      },
      {
        title: '住宿清单',
        href: '/start/accommodation',
        note: '卧具规格、购买方式与军训服装',
        icon: 'bed',
        keywords: '寝室 宿舍 卧具',
      },
      {
        title: '学生社团',
        href: '/organization/xsst',
        note: '算法、机器人与网络安全社团',
        icon: 'users',
        keywords: '社团',
      },
      {
        title: '新生问答',
        href: '/start/faq',
        note: '早晚自习、校园卡与课程常见问题',
        icon: 'chat',
      },
      {
        title: '校园生活总览',
        href: '/campus/',
        note: '校内生活专题与待补充内容',
        icon: 'campus',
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
        note: '接收名额与考核流程',
        icon: 'switch',
        keywords: '转专业条件',
      },
      {
        title: '学杂费缴费',
        href: '/start/payment',
        note: '缴费渠道、步骤与电子票据',
        icon: 'wallet',
        keywords: '交学费 缴学费',
      },
      {
        title: '学生资助',
        href: '/start/financial-aid',
        note: '生源地助学贷款与到校确认',
        icon: 'book',
        keywords: '助学贷款',
      },
      {
        title: '奖助学金',
        href: '/services/scholarship',
        note: '本科生与研究生奖助学金评定',
        icon: 'award',
        keywords: '奖学金 助学金',
      },
      {
        title: '党团事务',
        href: '/party/',
        note: '组织架构、学生支部与组织生活',
        icon: 'users',
      },
      {
        title: '办事指南总览',
        href: '/services/',
        note: '学业办理与学院政策索引',
        icon: 'list',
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
        href: '/events/',
        note: '学科竞赛与开源活动',
        icon: 'award',
        keywords: '找比赛 比赛 报名 学科竞赛',
      },
      {
        title: '算法竞赛入门',
        href: '/competitions/algorithm',
        note: '从基础编程到算法训练',
        icon: 'code',
        keywords: '备赛 ACM',
      },
      {
        title: 'Git 入门',
        href: '/development/git-basics',
        note: '从首次提交到发起 Pull Request',
        icon: 'branch',
        keywords: '版本管理',
      },
      {
        title: 'Linux 入门',
        href: '/development/linux-basics',
        note: '终端、常用命令与文件操作',
        icon: 'screen',
        keywords: '终端',
      },
      {
        title: '科研团队',
        href: '/research/platforms',
        note: '重点实验室、研究所与创新团队',
        icon: 'atom',
        keywords: '科研平台',
      },
      {
        title: '学科竞赛',
        href: '/competitions/',
        note: '竞赛方向与项目实践经验',
        icon: 'award',
      },
      {
        title: '开发与工具',
        href: '/development/',
        note: '开发环境与工具清单',
        icon: 'tools',
      },
      {
        title: '科研与项目',
        href: '/research/',
        note: '本科生科研准备与实验室方向',
        icon: 'book',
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
        note: '初试科目与备考安排',
        icon: 'books',
        keywords: '研究生',
      },
      {
        title: '推免申请',
        href: '/services/postgraduate',
        note: '基本条件、成绩计算与申请程序',
        icon: 'list',
        keywords: '保研',
      },
      {
        title: '本院硕士招生',
        href: '/career/cwnu-cs-master',
        note: '学位点、专业要求与招生方向',
        icon: 'cap',
        keywords: '研究生招生',
      },
      {
        title: '求职准备',
        href: '/career/#通用准备方向',
        note: '简历、项目经历与实习准备',
        icon: 'brief',
        keywords: '就业 简历 实习',
      },
      {
        title: '升学与就业总览',
        href: '/career/',
        note: '考研、升学与就业专题',
        icon: 'book',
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
        note: '按教研室或团队查找',
        icon: 'users',
        keywords: '找老师 师资',
      },
      {
        title: '办公室位置',
        href: '/organization/lab',
        note: '学院办公室与各类实验室分布',
        icon: 'map',
        keywords: '实验室位置',
      },
      {
        title: '行政与实验室教师',
        href: '/teacher/sys',
        note: '办公室团队与实验室团队',
        icon: 'screen',
        keywords: '行政老师 实验室老师',
      },
      {
        title: '学院概况与组织',
        href: '/organization/',
        note: '学院简介、专业方向与组织架构',
        icon: 'campus',
      },
    ],
  },
];

export const aboutSection: SiteSection = {
  id: 'about',
  title: '关于本站',
  activeMatch: '^/(about|faq|sponsor|contribute|contributors|leaderboard|account|review)/',
  links: [
    { href: '/about/', note: '知识库的定位与维护方式', icon: 'books', title: '项目介绍' },
    {
      href: '/about/trust',
      note: '来源标记、内容类型与更新时间',
      icon: 'list',
      title: '可信度与内容边界',
    },
    {
      href: '/contribute/',
      note: '上传资料、提交活动与改进页面',
      icon: 'branch',
      title: '投稿与共建',
    },
    {
      href: '/leaderboard/',
      note: '按学期查看共建者',
      icon: 'award',
      title: '贡献榜',
    },
    {
      href: '/about/contribute',
      note: '纠正错误或补充资料',
      icon: 'branch',
      title: '参与贡献',
    },
    { href: '/faq/', note: '常见问题与内容纠错渠道', icon: 'chat', title: '帮助与纠错' },
    { href: '/sponsor/', note: '查看维护工作背后的支持者', icon: 'heart', title: '赞助鸣谢' },
  ],
};

export const shortcuts = [
  { icon: 'books', title: '课程资料', href: sectionHref('courses') },
  { icon: 'list', title: '通识选课', href: '/course/xk#elective-course-title' },
  { icon: 'clock', title: '作息时间', href: '/start/sh' },
  { icon: 'map', title: '校园地图', href: '/start/xingshu-campus-map' },
  { icon: 'switch', title: '转专业', href: '/services/transfer-major' },
  { icon: 'cap', title: '新生指南', href: '/start/' },
];
