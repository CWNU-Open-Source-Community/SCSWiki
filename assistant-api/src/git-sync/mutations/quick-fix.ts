import type { PayloadOf } from '@scswiki/shared';
import { matches } from '../../content/base-state';
import { MutationError, type ApprovedSubmission } from '../render';

export function quickFix(s: ApprovedSubmission, p: PayloadOf<'quick_fix'>, body: string) {
  const r = s.resolution && 'resolvedQuote' in s.resolution ? s.resolution : null;
  const quote = r?.resolvedQuote ?? p.quote;
  const replacement = r?.resolvedReplacement ?? p.replacement;
  if (!quote || replacement === undefined || (!r && !replacement))
    throw new MutationError('quote_not_found');
  const positions = matches(body, quote, p.anchor);
  if (positions.length !== 1) throw new MutationError('quote_not_found');
  return body.slice(0, positions[0]) + replacement + body.slice(positions[0] + quote.length);
}
