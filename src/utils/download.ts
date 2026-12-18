// Platform-aware file download for blobs (backup ZIP, CSV, Anki .apkg).
// Web: temporary anchor download. Desktop: native save dialog + fs write.

import { isDesktopMode } from './platform';

export async function downloadBlob(blob: Blob, filename: string): Promise<boolean> {
  if (isDesktopMode()) {
    const { saveBinaryFile } = await import('@/lib/tauri');
    const bytes = new Uint8Array(await blob.arrayBuffer());
    return saveBinaryFile(bytes, filename);
  }

  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
  return true;
}
