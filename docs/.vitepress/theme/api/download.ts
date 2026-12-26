function deriveFilenameFromUrl(rawUrl: string): string {
  try {
    const parsed = new URL(
      rawUrl,
      typeof window !== 'undefined' ? window.location.origin : 'https://scswiki.com',
    );
    const segment = parsed.pathname.split('/').filter(Boolean).pop();
    if (segment) {
      return decodeURIComponent(segment);
    }
  } catch {
    // Fall back to default filename.
  }
  return 'download';
}

function triggerAnchorDownload(href: string, filename: string): void {
  const anchor = document.createElement('a');
  anchor.href = href;
  anchor.download = filename;
  anchor.rel = 'noopener';
  anchor.style.display = 'none';
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
}

export function isSameOriginDownloadUrl(url: string): boolean {
  if (typeof window === 'undefined') return false;
  if (url.startsWith('blob:') || url.startsWith('data:')) return true;
  try {
    const parsed = new URL(url, window.location.origin);
    return parsed.origin === window.location.origin;
  } catch {
    return false;
  }
}

/**
 * Downloads a file while handling cross-origin CDN objects where `<a download>`
 * is ignored by browsers (F6.5). Falls back to opening a safe new tab on error.
 */
export async function downloadCrossOriginFile(url: string, filename?: string): Promise<void> {
  if (typeof window === 'undefined' || typeof document === 'undefined') {
    return;
  }

  const effectiveFilename = filename?.trim() || deriveFilenameFromUrl(url);
  let resolvedHref = url;
  try {
    resolvedHref = new URL(url, window.location.origin).href;
  } catch {
    return;
  }

  if (isSameOriginDownloadUrl(resolvedHref)) {
    triggerAnchorDownload(resolvedHref, effectiveFilename);
    return;
  }

  try {
    const response = await fetch(resolvedHref, {
      method: 'GET',
      mode: 'cors',
      credentials: 'omit',
    });
    if (!response.ok) {
      throw new Error(`Download failed with status ${response.status}`);
    }
    const blob = await response.blob();
    const objectUrl = URL.createObjectURL(blob);
    triggerAnchorDownload(objectUrl, effectiveFilename);
    setTimeout(() => {
      URL.revokeObjectURL(objectUrl);
    }, 30_000);
  } catch {
    window.open(resolvedHref, '_blank', 'noopener,noreferrer');
  }
}
