import type { SubmissionPayload } from './contracts/submissions';

export const pointTiers = {
  quick_fix: { min: 5, max: 10, default: 5 },
  faq_guide: { min: 15, max: 30, default: 15 },
  event_entry: { min: 15, max: 30, default: 15 },
  page_revision: { min: 15, max: 30, default: 15 },
  course_material: { min: 30, max: 50, default: 30 },
  major_guide: { min: 60, max: 100, default: 60 },
} as const;
export type PointReason = keyof typeof pointTiers;

// The reason equals the submission type, except major_guide for a new guide page.
export function allowedReasons(payload: SubmissionPayload): PointReason[] {
  const isGuide = payload.type === 'faq_guide' && payload.kind === 'guide';
  return isGuide ? ['faq_guide', 'major_guide'] : [payload.type];
}

// Anti-farming merge rule, B4.6a.
export const microEditReasons = ['quick_fix', 'page_revision'] as const;
export const microEditWindowDays = 7;
export type MicroEditGroup = { anchorLedgerId: string; reasons: PointReason[]; netPoints: number };
export type PointRange = {
  min: number;
  max: number;
  default: number;
  mergedIntoLedgerId: string | null;
};

export function pointRange(reason: PointReason, group: MicroEditGroup | null): PointRange {
  const tier = pointTiers[reason];
  if (!group || !(microEditReasons as readonly string[]).includes(reason)) {
    return { ...tier, mergedIntoLedgerId: null };
  }
  const cap = Math.max(tier.max, ...group.reasons.map((item) => pointTiers[item].max));
  const left = Math.max(0, Math.min(tier.max, cap - group.netPoints));
  return { min: 0, max: left, default: 0, mergedIntoLedgerId: group.anchorLedgerId };
}

// Automatic honour points for history claimed before launch (B4.2a).
// `alreadyAwarded` is the user's unreversed legacy total, so 200 is a limit per person, not per claim.
export function legacyAwards(commitsBySemester: Record<string, number>, alreadyAwarded = 0) {
  let left = Math.max(0, 200 - alreadyAwarded);
  return Object.entries(commitsBySemester)
    .sort(([a], [b]) => (a < b ? 1 : -1))
    .flatMap(([semester, commits]) => {
      const points = Math.min(50, commits * 5, left);
      left -= points;
      return points > 0 ? [{ semester, points }] : [];
    });
}

export function semesterKey(date: Date): string {
  const shanghai = new Date(date.getTime() + 8 * 60 * 60 * 1000);
  const year = shanghai.getUTCFullYear();
  const month = shanghai.getUTCMonth() + 1;
  if (month === 1) return `${year - 1}-Fall`;
  return month >= 8 ? `${year}-Fall` : `${year}-Spring`;
}
