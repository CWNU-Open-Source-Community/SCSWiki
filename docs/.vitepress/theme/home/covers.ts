import type { CourseId } from './catalog';

// Each edition pairs its paper with a legible title and matching line art.
const midnight = ['#222b4e', '#f9faff', '#b1c8ff'] as const;
const silver = ['#e5e8f0', '#22293e', '#52658c'] as const;
const glacier = ['#d2def7', '#1d2c50', '#375ba1'] as const;
const iris = ['#535caa', '#fff', '#e1e6ff'] as const;
const lilac = ['#e0def7', '#2c2c50', '#635ca9'] as const;
const graphite = ['#343a50', '#f7f9ff', '#ccd5ff'] as const;

export const covers = {
  'advanced-math': ['Calculus', ...midnight, 'torus'],
  c: ['C Programming', ...silver, 'code'],
  'computer-network': ['Computer Networks', ...glacier, 'network'],
  'linear-algebra': ['Linear Algebra', ...iris, 'space'],
  'computer-organization': ['Computer Architecture', ...silver, 'chip'],
  'database-theory': ['Database Systems', ...lilac, 'database'],
  'discrete-mathematics': ['Discrete Mathematics', ...graphite, 'graph'],
  'computer-os': ['Operating Systems', ...silver, 'layers'],
  software: ['Software Projects', ...glacier, 'grid'],
  physics: ['Physics', ...lilac, 'atom'],
  'web-frontend': ['Web Development', ...iris, 'web'],
  javaweb: ['Java Web', ...glacier, 'wave'],
  'programming-practicum-ii': ['Programming Practicum II', ...graphite, 'layers'],
  microcontroller: ['Microcontrollers', ...silver, 'circuit'],
  'situation-and-policy': ['Current Affairs', ...midnight, 'globe'],
  'military-theory': ['Military Theory', ...graphite, 'grid'],
  xjp: ['Political Theory', ...lilac, 'pages'],
  'algorithm-design': ['Algorithms', ...silver, 'tree'],
  'probability-and-statistics': ['Probability & Statistics', ...midnight, 'bell'],
  'postgraduate-408': ['CS 408', ...graphite, 'pages'],
} as const satisfies Record<CourseId, readonly [string, string, string, string, string]>;

export function coverStyle(id: CourseId) {
  const [, paper, ink, drawing] = covers[id];
  return { '--cover': paper, '--ink': ink, '--drawing': drawing };
}
