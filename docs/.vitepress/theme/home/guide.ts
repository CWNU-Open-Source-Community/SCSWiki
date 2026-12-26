import { aboutSection, siteSections, type SiteLink } from '../../site-map';

interface Topic extends SiteLink {
  links: SiteLink[];
}

interface Guide {
  overview: SiteLink;
  lead: SiteLink;
  action: string;
  preview: Topic;
  heading: string;
  links: SiteLink[];
  map?: SiteLink;
  more?: Topic;
}

const nav = new Map(
  [...siteSections, aboutSection].flatMap(({ links }) =>
    links.map((item) => [item.href, item] as const),
  ),
);

function page(href: string) {
  const item = nav.get(href);
  if (!item) throw Error('栏目导航缺少 ' + href);
  return item;
}

function topic(href: string, anchors: [string, string][]): Topic {
  return {
    ...page(href),
    links: anchors.map(([title, id]) => ({ title, href: href + '#' + id })),
  };
}

function entry(title: string, href: string, note: string, icon: string): SiteLink {
  return { title, href, note, icon };
}

export const guides: Record<string, Guide> = {
  campus: {
    overview: page('/campus/'),
    lead: page('/start/'),
    action: '查看报到安排',
    preview: { ...page('/start/sh'), links: [] },
    heading: '入校与日常',
    map: page('/start/xingshu-campus-map'),
    links: [
      page('/start/online-registration'),
      page('/start/accommodation'),
      entry('档案与户口', '/start/records-and-household', '学籍档案、组织关系与户口迁移', 'folder'),
      entry('军训专题', '/start/jx', '军训准备与往届手册', 'flag'),
      entry('报到安全', '/start/arrival-safety', '出行、报到与住宿安全', 'shield'),
      page('/organization/xsst'),
    ],
    more: topic('/start/faq', [
      ['大一要上早晚自习吗？', '_1-是否有早晚自习'],
      ['一定要买校园卡吗？', '_3-是否一定要购买校园卡'],
      ['快递在哪里取？', '_17-快递在哪里拿-外卖怎么买'],
    ]),
  },
  services: {
    overview: page('/services/'),
    lead: page('/services/transfer-major'),
    action: '查看申请条件',
    preview: topic('/services/scholarship', [
      ['学校专业奖学金', '学校专业奖学金'],
      ['国家奖助学金', '国家奖助学金'],
      ['研究生奖学金', '硕士研究生奖学金-学院-2023-版细则'],
      ['社会与校友专项', '社会与校友专项奖助学金'],
    ]),
    heading: '费用与学业办理',
    links: [
      page('/start/payment'),
      page('/start/financial-aid'),
      entry('保健课申请', '/services/health-class', '体育课转修保健课申请表', 'heart'),
      entry(
        '组织关系转接',
        '/start/records-and-household#团员组织关系',
        '团员材料提交与线上转接',
        'folder',
      ),
      entry('卓越教师班', '/services/excellent-teacher', '选拔对象、考核方式与培养特色', 'book'),
      entry('网鼎卓越班', '/services/zyb', '遴选条件与实战课程', 'shield'),
    ],
    more: {
      ...page('/party/'),
      links: [
        { title: '学生支部设置', href: '/party/#学院党组织与学生支部设置' },
        { title: '入党流程', href: '/party/join' },
        { title: '党团评选制度', href: '/party/selection' },
      ],
    },
  },
  research: {
    overview: page('/competitions/'),
    lead: page('/events/'),
    action: '浏览活动',
    preview: topic('/research/platforms', [
      ['物联网与大数据分析实验室', '物联网感知与大数据分析南充市重点实验室'],
      ['人工智能研究所', '人工智能研究所-校级'],
      ['图像智能分析创新团队', '图像智能分析创新团队-校级'],
      ['本科生科研渠道', '本科生了解科研的公开渠道'],
    ]),
    heading: '学习与实践',
    links: [
      page('/competitions/algorithm'),
      page('/research/'),
      page('/development/git-basics'),
      page('/development/linux-basics'),
      entry(
        '程序设计语言',
        '/start/programming-languages',
        '语言特点、应用场景与代码示例',
        'braces',
      ),
      page('/development/'),
    ],
    more: topic('/organization/xsst', [
      ['程序设计算法协会', '程序设计算法协会'],
      ['AIIC 机器人社团', 'aiic机器人社团'],
      ['网安协会', '网安协会'],
    ]),
  },
  career: {
    overview: page('/career/'),
    lead: page('/career/postgraduate-exam'),
    action: '查看备考流程',
    preview: topic('/career/cwnu-cs-master', [
      ['硕士学位点与招生方向', '硕士学位点与招生方向'],
      ['2027 年报考专业要求', '_2027-年报考前置专业要求'],
      ['2027 年推免复试范围', '_2027-年接收推免复试形式与考察范围'],
      ['历年复试细则', '历史复试细则与相关入口'],
    ]),
    heading: '升学与求职准备',
    links: [
      page('/services/postgraduate'),
      page('/career/#通用准备方向'),
      entry('硕士生导师', '/teacher/ssds', '导师名单与研究方向', 'users'),
      entry(
        '实习实践',
        '/start/international-exchange#实习实践',
        '国（境）外实习实践项目',
        'screen',
      ),
      page('/research/platforms'),
      entry(
        '海外就业',
        '/start/international-exchange#海外就业',
        '新加坡华文幼儿教师项目',
        'globe',
      ),
    ],
    more: {
      title: '国（境）外交流',
      href: '/start/international-exchange',
      links: [
        { title: '交换访学', href: '/start/international-exchange#交换访学' },
        { title: '国（境）外学历提升', href: '/start/international-exchange#国-境-外学历提升' },
        { title: '申请前要确认什么？', href: '/start/international-exchange#申请前要确认' },
      ],
    },
  },
  faculty: {
    overview: page('/organization/'),
    lead: page('/teacher/'),
    action: '查看教师目录',
    preview: {
      title: '教研室',
      href: '/teacher/jys',
      links: ['计算机科学与技术', '软件工程', '网络空间安全'].map((title) => ({
        title,
        href: '/teacher/jys#' + title + '教研室',
      })),
    },
    heading: '团队与办公室',
    links: [
      entry('学院领导', '/organization/ldbz', '领导班子与组织机构', 'campus'),
      page('/organization/lab'),
      entry('学工团队', '/teacher/xgtd', '辅导员与学生工作分工', 'users'),
      page('/teacher/sys'),
      entry('硕士生导师', '/teacher/ssds', '导师名单与研究方向', 'cap'),
      page('/research/platforms'),
    ],
    more: {
      title: '本科专业',
      href: '/organization/#专业介绍',
      links: [
        { title: '计算机科学与技术（师范）', href: '/organization/#计算机科学与技术-师范' },
        { title: '软件工程', href: '/organization/#软件工程' },
        { title: '网络空间安全', href: '/organization/#网络空间安全' },
      ],
    },
  },
  about: {
    overview: page('/about/'),
    lead: page('/about/contribute'),
    action: '查看贡献流程',
    preview: {
      ...page('/faq/'),
      links: [
        { title: '使用说明', href: '/about/usage' },
        page('/about/trust'),
        { title: '隐私与内容边界', href: '/about/privacy-boundary' },
        { title: '如何反馈内容错误？', href: '/faq/content-correction' },
      ],
    },
    heading: '社区与支持',
    links: [
      page('/contribute/'),
      page('/leaderboard/'),
      entry(
        '项目仓库',
        'https://github.com/CWNU-Open-Source-Community/SCSWiki',
        '在 GitHub 查看源码与变更记录',
        'code',
      ),
      entry('加入交流群', 'https://qm.qq.com/q/GKen4KYYaC', '交流资料与使用反馈', 'chat'),
      page('/sponsor/'),
      entry('Git 入门', '/development/git-basics', '从首次提交到创建 Pull Request', 'branch'),
    ],
  },
};
