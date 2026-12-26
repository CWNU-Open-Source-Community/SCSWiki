import { describe, expect, it } from 'vitest';
import type { SubmissionPayload } from '../src/contracts/submissions';
import { pointReasons } from '../src/enums';
import {
  allowedReasons,
  legacyAwards,
  pointRange,
  pointTiers,
  semesterKey,
  type MicroEditGroup,
} from '../src/points';
import { validPayloads } from './payloads';

describe('point tiers', () => {
  it('has one tier per reason of the database enum', () => {
    expect(Object.keys(pointTiers).sort()).toEqual([...pointReasons].sort());
    expect(pointTiers).toEqual({
      quick_fix: { min: 5, max: 10, default: 5 },
      faq_guide: { min: 15, max: 30, default: 15 },
      event_entry: { min: 15, max: 30, default: 15 },
      page_revision: { min: 15, max: 30, default: 15 },
      course_material: { min: 30, max: 50, default: 30 },
      major_guide: { min: 60, max: 100, default: 60 },
    });
  });

  it('allows major_guide only for a new guide page', () => {
    const reasons = Object.fromEntries(
      Object.entries(validPayloads).map(([name, payload]) => [
        name,
        allowedReasons(payload as SubmissionPayload),
      ]),
    );
    expect(reasons).toEqual({
      course_material: ['course_material'],
      event_entry: ['event_entry'],
      page_revision: ['page_revision'],
      faq: ['faq_guide'],
      guide: ['faq_guide', 'major_guide'],
      quick_fix: ['quick_fix'],
    });
  });
});

describe('pointRange (B4.6a)', () => {
  const group = (netPoints: number, ...reasons: MicroEditGroup['reasons']): MicroEditGroup => ({
    anchorLedgerId: 'anchor',
    reasons,
    netPoints,
  });

  it('is the tier without a group', () => {
    expect(pointRange('quick_fix', null)).toEqual({
      min: 5,
      max: 10,
      default: 5,
      mergedIntoLedgerId: null,
    });
  });

  it.each([
    ['a fix worth 8 leaves 2', 'quick_fix', group(8, 'quick_fix'), 2],
    ['a full cap leaves nothing', 'quick_fix', group(10, 'quick_fix'), 0],
    ['an exceeded cap never goes negative', 'quick_fix', group(40, 'page_revision'), 0],
    ['a revision raises the cap to 30', 'page_revision', group(8, 'quick_fix'), 22],
    [
      'a fix after a revision stays within its own tier',
      'quick_fix',
      group(15, 'page_revision'),
      10,
    ],
    ['reversed points are given back', 'page_revision', group(0, 'page_revision'), 30],
  ] as const)('%s', (_name, reason, edits, max) => {
    expect(pointRange(reason, edits)).toEqual({
      min: 0,
      max,
      default: 0,
      mergedIntoLedgerId: 'anchor',
    });
  });

  it.each(['faq_guide', 'event_entry', 'course_material', 'major_guide'] as const)(
    'never merges %s',
    (reason) =>
      expect(pointRange(reason, group(10, 'quick_fix'))).toEqual({
        ...pointTiers[reason],
        mergedIntoLedgerId: null,
      }),
  );
});

describe('legacyAwards (B4.2a)', () => {
  it('gives 5 points per commit and at most 50 per semester, newest first', () => {
    expect(legacyAwards({ '2025-Spring': 3, '2026-Fall': 10, '2026-Spring': 11 })).toEqual([
      { semester: '2026-Spring', points: 50 },
      { semester: '2026-Fall', points: 50 },
      { semester: '2025-Spring', points: 15 },
    ]);
  });
  it('stops at 200 per person, earlier claims included', () => {
    const six = Object.fromEntries(
      [2021, 2022, 2023, 2024, 2025, 2026].map((y) => [`${y}-Fall`, 99]),
    );
    expect(legacyAwards(six).map(({ semester }) => semester)).toEqual([
      '2026-Fall',
      '2025-Fall',
      '2024-Fall',
      '2023-Fall',
    ]);
    expect(legacyAwards(six, 170)).toEqual([{ semester: '2026-Fall', points: 30 }]);
    expect(legacyAwards(six, 200)).toEqual([]);
    expect(legacyAwards(six, 999)).toEqual([]);
    expect(legacyAwards({ '2026-Fall': 0 })).toEqual([]);
    expect(legacyAwards({})).toEqual([]);
  });
});

describe('semesterKey', () => {
  it.each([
    // Fall runs from 1 August to 31 January, Spring from 1 February to 31 July, Asia/Shanghai.
    ['2026-07-31T23:59:59.999+08:00', '2026-Spring'],
    ['2026-08-01T00:00:00.000+08:00', '2026-Fall'],
    ['2026-12-31T23:59:59.999+08:00', '2026-Fall'],
    ['2027-01-01T00:00:00.000+08:00', '2026-Fall'],
    ['2027-01-31T23:59:59.999+08:00', '2026-Fall'],
    ['2027-02-01T00:00:00.000+08:00', '2027-Spring'],
    // The same instants in UTC lie on the previous day.
    ['2026-07-31T15:59:59.999Z', '2026-Spring'],
    ['2026-07-31T16:00:00.000Z', '2026-Fall'],
    ['2027-01-31T15:59:59.999Z', '2026-Fall'],
    ['2027-01-31T16:00:00.000Z', '2027-Spring'],
    ['2028-02-29T12:00:00.000Z', '2028-Spring'],
  ])('%s is %s', (instant, expected) => expect(semesterKey(new Date(instant))).toBe(expected));
});
