export class DeadlineError extends Error {}
// Some transports ignore AbortSignal. Bound the wait independently and absorb late rejections.
export async function withDeadline<T>(
  ms: number,
  work: (signal: AbortSignal) => Promise<T>,
  parent?: AbortSignal,
): Promise<T> {
  const controller = new AbortController();
  const signal = parent ? AbortSignal.any([parent, controller.signal]) : controller.signal;
  const timer = setTimeout(() => controller.abort(new DeadlineError()), Math.max(0, ms));
  let stop: () => void = () => {};
  const expired = new Promise<never>((_, reject) => {
    stop = () => reject(signal.reason);
    if (signal.aborted) stop();
    else signal.addEventListener('abort', stop, { once: true });
  });
  try {
    return await Promise.race([
      expired,
      Promise.resolve().then(() => {
        signal.throwIfAborted();
        return work(signal);
      }),
    ]);
  } finally {
    signal.removeEventListener('abort', stop);
    clearTimeout(timer);
  }
}

export function clampText(input: string, max = 600) {
  const points = [...input.trim()];
  if (points.length <= max) return { text: points.join(''), truncated: false };
  if (max <= 0) return { text: '', truncated: true };
  const head = points.slice(0, max - 1).join('');
  const threshold = Math.floor(head.length * 0.6);
  const sentence = Math.max(head.lastIndexOf('。'), head.lastIndexOf('！'), head.lastIndexOf('？'));
  const lineBreak = head.lastIndexOf('\n');
  const cut =
    sentence >= threshold
      ? head.slice(0, sentence + 1)
      : lineBreak >= threshold
        ? head.slice(0, lineBreak).trimEnd()
        : head.trimEnd();
  return {
    text: cut + '…',
    truncated: true,
  };
}
