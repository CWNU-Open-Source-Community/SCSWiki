export const courseAliases: Record<string, string[]> = {
  'advanced-math': ['高数'],
  'linear-algebra': ['线代'],
  'computer-network': ['计网', '计算机网络'],
  'computer-organization': ['计组'],
  'computer-os': ['操作系统', 'OS'],
  'discrete-mathematics': ['离散'],
  'database-theory': ['数据库'],
  physics: ['大物'],
  'probability-and-statistics': ['概率论', '概率统计'],
  c: ['C语言', 'C程序设计', 'C'],
  'web-frontend': ['前端'],
  'programming-practicum-ii': [
    '程序设计技能实训2',
    '程序设计技能实训二',
    '程序设计实训Ⅱ',
    'Java实训',
    'Java Swing 实训',
  ],
  'military-theory': ['军理'],
  xjp: ['习思想'],
  'postgraduate-408': ['408', '考研408', '统考408', '计算机统考', '计算机学科专业基础'],
};

export function normalizeSearchText(text: string) {
  return text
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\s·_-]/g, '');
}
