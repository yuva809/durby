import { type BarcodeLookup, barcodeLookupSchema } from '@durby/shared';
import { type Api, read, type Result } from '../api-call';

/**
 * Barcodes (docs/modules/inventory.md → Barcodes, ADR 0088): what a scanned code is, and reading codes from the
 * camera, with the browser's own BarcodeDetector where it exists (Android Chrome) and zxing elsewhere (iPhones),
 * loaded only when a camera opens.
 */

export const lookupBarcode = (store: Api, code: string): Promise<Result<BarcodeLookup>> =>
  read(store, `/api/v1/inventory/barcodes/${encodeURIComponent(code)}`, barcodeLookupSchema);

/** Retail and warehouse codes; QR for supplier labels. */
const FORMATS = ['ean_13', 'ean_8', 'upc_a', 'upc_e', 'code_128', 'code_39', 'itf', 'qr_code'];

interface Detector {
  detect(source: HTMLVideoElement): Promise<{ rawValue: string }[]>;
}
interface DetectorClass {
  new (options: { formats: string[] }): Detector;
  getSupportedFormats?: () => Promise<string[]>;
}

export interface Reader {
  engine: 'native' | 'zxing';
  stop(): void;
}

/**
 * Reads codes from a playing video until stopped; `onCode` gets each code read. The native detector is polled a few
 * times a second; zxing runs its own loop.
 */
export async function startReader(
  video: HTMLVideoElement,
  onCode: (code: string) => void,
  scope: { BarcodeDetector?: DetectorClass } = globalThis as never,
): Promise<Reader> {
  const Native = scope.BarcodeDetector;
  if (Native) {
    const supported = (await Native.getSupportedFormats?.()) ?? FORMATS;
    const detector = new Native({ formats: FORMATS.filter((f) => supported.includes(f)) });
    let stopped = false;
    const tick = async () => {
      if (stopped) return;
      try {
        const [found] = await detector.detect(video);
        if (found?.rawValue && !stopped) onCode(found.rawValue);
      } catch {
        // A frame that isn't ready yet: try the next one.
      }
      if (!stopped) setTimeout(() => void tick(), 200);
    };
    void tick();
    return {
      engine: 'native',
      stop: () => {
        stopped = true;
      },
    };
  }
  const { BrowserMultiFormatReader } = await import('@zxing/browser');
  const controls = await new BrowserMultiFormatReader().decodeFromVideoElement(video, (result) => {
    if (result) onCode(result.getText());
  });
  return { engine: 'zxing', stop: () => controls.stop() };
}
