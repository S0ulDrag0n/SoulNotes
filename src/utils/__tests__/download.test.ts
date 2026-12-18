// Vitest globals are available - no explicit imports needed
import { downloadBlob } from '../download';

const h = vi.hoisted(() => ({
  isDesktop: false,
  saveBinaryFile: vi.fn(async (_bytes: Uint8Array, _filename: string) => true),
}));

vi.mock('../platform', () => ({
  isDesktopMode: () => h.isDesktop,
}));

vi.mock('@/lib/tauri', () => ({
  saveBinaryFile: (bytes: Uint8Array, filename: string) => h.saveBinaryFile(bytes, filename),
}));

let clickSpy: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  vi.clearAllMocks();
  h.isDesktop = false;
  (URL as unknown as Record<string, unknown>).createObjectURL = vi.fn(() => 'blob:fake');
  (URL as unknown as Record<string, unknown>).revokeObjectURL = vi.fn();
  clickSpy = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
});

afterEach(() => {
  delete (URL as unknown as Record<string, unknown>).createObjectURL;
  delete (URL as unknown as Record<string, unknown>).revokeObjectURL;
  vi.restoreAllMocks();
});

describe('downloadBlob', () => {
  it('web: clicks a temporary anchor and revokes the object URL', async () => {
    const blob = new Blob(['x']);
    await expect(downloadBlob(blob, 'file.zip')).resolves.toBe(true);

    const anchor = clickSpy.mock.contexts[0] as HTMLAnchorElement;
    expect(anchor.download).toBe('file.zip');
    expect(anchor.href).toBe('blob:fake');
    expect(document.querySelector('a[download]')).toBeNull();
    expect(h.saveBinaryFile).not.toHaveBeenCalled();
  });

  it('desktop: uses the native save dialog path with the blob bytes', async () => {
    h.isDesktop = true;
    const blob = new Blob([new Uint8Array([1, 2, 3])]);

    await expect(downloadBlob(blob, 'backup.zip')).resolves.toBe(true);

    expect(h.saveBinaryFile).toHaveBeenCalledTimes(1);
    const [bytes, filename] = h.saveBinaryFile.mock.calls[0];
    expect(filename).toBe('backup.zip');
    expect(Array.from(bytes)).toEqual([1, 2, 3]);
    expect(clickSpy).not.toHaveBeenCalled();
  });
});
