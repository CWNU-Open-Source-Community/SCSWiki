// Keep the complete original prefix, including CRLF, when editing an existing file.
export function splitPage(source: string) {
  const match = /^(?:\uFEFF)?---\r?\n[\s\S]*?^---(?:\r?\n|$)/m.exec(source);
  const front = match?.index === 0 ? match[0] : '';
  return { front, body: source.slice(front.length) };
}
