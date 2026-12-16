// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { startReader } from './barcode';

const decodeFromVideoElement = vi.fn();
vi.mock('@zxing/browser', () => ({
  BrowserMultiFormatReader: class {
    decodeFromVideoElement = decodeFromVideoElement;
  },
}));

afterEach(() => {
  vi.useRealTimers();
  decodeFromVideoElement.mockReset();
});

describe('startReader (ADR 0088)', () => {
  it("uses the browser's own detector where there is one", async () => {
    vi.useFakeTimers();
    const detect = vi
      .fn()
      .mockResolvedValueOnce([])
      .mockResolvedValue([{ rawValue: '4006381333931' }]);
    class Native {
      static getSupportedFormats = () => Promise.resolve(['ean_13', 'qr_code']);
      constructor(public options: { formats: string[] }) {}
      detect = detect;
    }
    const codes: string[] = [];
    const reader = await startReader(document.createElement('video'), (c) => codes.push(c), {
      BarcodeDetector: Native,
    });
    expect(reader.engine).toBe('native');
    await vi.advanceTimersByTimeAsync(500);
    expect(codes[0]).toBe('4006381333931');
    reader.stop();
    const seen = detect.mock.calls.length;
    await vi.advanceTimersByTimeAsync(1000);
    expect(detect.mock.calls.length).toBe(seen);
    expect(decodeFromVideoElement).not.toHaveBeenCalled();
  });

  it('falls back to zxing and stops it', async () => {
    const stop = vi.fn();
    decodeFromVideoElement.mockImplementation((_video, callback: (r: unknown) => void) => {
      callback(undefined);
      callback({ getText: () => '12345670' });
      return Promise.resolve({ stop });
    });
    const codes: string[] = [];
    const reader = await startReader(document.createElement('video'), (c) => codes.push(c), {});
    expect(reader.engine).toBe('zxing');
    expect(codes).toEqual(['12345670']);
    reader.stop();
    expect(stop).toHaveBeenCalled();
  });
});
