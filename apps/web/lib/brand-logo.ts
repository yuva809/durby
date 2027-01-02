import { logoSize } from './pos/bill-logo';

/** An image ready for a PDF. */
export interface PdfLogo {
  /** A JPEG data URL, on white. */
  data: string;
  width: number;
  height: number;
}

/** Sharp at its size on paper, and small in the file. */
const BOX = { width: 800, height: 400 };

/**
 * The brand's logo (ADR 0015 §4) as a PDF takes it: PDFs know neither WebP nor SVG. Null when it can't be read: a
 * document without its logo is better than none.
 */
export async function brandLogo(url: string): Promise<PdfLogo | null> {
  try {
    const image = new Image();
    image.src = url;
    await image.decode();
    const { width, height } = logoSize(image.naturalWidth, image.naturalHeight, BOX);
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext('2d');
    if (!context) return null;
    context.fillStyle = 'white';
    context.fillRect(0, 0, width, height);
    context.drawImage(image, 0, 0, width, height);
    const data = canvas.toDataURL('image/jpeg', 0.92);
    return data.startsWith('data:image/jpeg;') ? { data, width, height } : null;
  } catch {
    return null;
  }
}
