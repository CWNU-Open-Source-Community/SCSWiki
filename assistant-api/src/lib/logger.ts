// Deliberately accept no request objects, URLs, arbitrary exceptions or free-form details.
export function logEvent(
  event:
    | 'api.started'
    | 'api.stopped'
    | 'worker.started'
    | 'worker.stopped'
    | 'worker.failed'
    | 'worker.digest_failed'
    | 'attachment.av_degraded'
    | 'worker.ai_prereview_failed',
) {
  console.info(JSON.stringify({ event, at: new Date().toISOString() }));
}
