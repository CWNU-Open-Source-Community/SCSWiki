import type { CourseId } from './catalog';

// The spine, ink and line art come from one palette in both shelf and reader views.
export const covers = {
  'advanced-math': ['Calculus', '#1f345d', '#f5f7ff', '#a5c8ff', 'torus'],
  c: ['C Programming', '#f6e5ce', '#492817', '#c34824', 'code'],
  'computer-network': ['Computer Networks', '#dae8f7', '#1c3452', '#345eb1', 'network'],
  'linear-algebra': ['Linear Algebra', '#e7e1f5', '#342751', '#694f9f', 'space'],
  'computer-organization': ['Computer Architecture', '#e2e4e9', '#282a38', '#51576e', 'chip'],
  'database-theory': ['Database Systems', '#e5def1', '#3b2c54', '#80599f', 'database'],
  'discrete-mathematics': ['Discrete Mathematics', '#342d46', '#f8f5ff', '#d4b8fe', 'graph'],
  'computer-os': ['Operating Systems', '#ece8e0', '#362f23', '#947040', 'layers'],
  software: ['Software Projects', '#f4ded9', '#4b2d2c', '#aa4b3e', 'grid'],
  physics: ['Physics', '#dfe8f9', '#20314c', '#365590', 'atom'],
  'web-frontend': ['Web Development', '#27282e', '#f7f7fa', '#e4e5fb', 'web'],
  javaweb: ['Java Web', '#f5e4ce', '#4b311c', '#bd7132', 'wave'],
  microcontroller: ['Microcontrollers', '#dae2e9', '#1b2d44', '#436088', 'chip'],
  'situation-and-policy': ['Current Affairs', '#e7e4ed', '#382d4a', '#695781', 'globe'],
  xjp: ['Political Theory', '#804139', '#fff5ea', '#f9c7a0', 'pages'],
  'algorithm-design': ['Algorithms', '#dadff3', '#292c4e', '#515ba9', 'tree'],
  'probability-and-statistics': [
    'Probability & Statistics',
    '#e9dfd5',
    '#433327',
    '#95603c',
    'bell',
  ],
} as const satisfies Record<CourseId, readonly [string, string, string, string, string]>;

export function coverStyle(id: CourseId) {
  const [, paper, ink, drawing] = covers[id];
  return { '--cover': paper, '--ink': ink, '--drawing': drawing };
}
