import type { PayloadOf } from '@scswiki/shared';
import { mergeBody } from '../../content/base-state';
import { MutationError, newline, type ApprovedSubmission } from '../render';

export async function pageRevision(
  s: ApprovedSubmission,
  p: PayloadOf<'page_revision'>,
  body: string,
) {
  const r = s.resolution && 'resolvedBody' in s.resolution ? s.resolution : null;
  const base = r?.againstBody ?? s.baseBody;
  const next = newline(r?.resolvedBody ?? p.proposedBody);
  if (base == null) throw new MutationError('base_conflict');
  if (body === base) return next;
  const merged = await mergeBody(body, base, next);
  if (merged === null) throw new MutationError('base_conflict');
  return merged;
}
