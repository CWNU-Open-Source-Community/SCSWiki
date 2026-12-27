const signedQuery =
  /(?:^|[&;])(?:x-(?:amz|goog|oss|cos)-|[^=&]*(?:signature|credential|token|sig)[^=&]*=)/i;

// Only signed addresses lose their query. A link such as /account/contribution?id=… needs it.
export function redact(text: string): string {
  return text
    .replace(/scs_pat_[A-Za-z0-9_-]+/g, 'scs_pat_***')
    .replace(/(https?:\/\/[^\s?"'<>\\]+)\?([^\s"'<>\\]*)/gi, (url, base, query) =>
      signedQuery.test(query) ? base : url,
    );
}

export function terminal(text: string, tty?: boolean) {
  return tty ? text.replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g, '') : text;
}

// Only the captured writer may send results or protocol frames to the caller.
// No third-party code is imported until this guard is in place.
export function protectStreams() {
  const stdout = process.stdout.write.bind(process.stdout);
  const stderr = process.stderr.write.bind(process.stderr);
  process.stderr.write = ((chunk: string | Uint8Array, ...args: unknown[]) => {
    const text = typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString();
    return Reflect.apply(stderr, process.stderr, [
      terminal(redact(text), process.stderr.isTTY),
      ...args,
    ]);
  }) as typeof process.stderr.write;
  process.stdout.write = process.stderr.write;
  console.log = console.info = console.debug = console.error.bind(console);
  return stdout;
}
