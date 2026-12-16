import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';

/** The text of each page of a PDF. */
export async function pdfText(data: Uint8Array): Promise<string[]> {
  const pdf = await getDocument({ data: new Uint8Array(data), verbosity: 0 }).promise;
  const pages: string[] = [];
  for (let i = 1; i <= pdf.numPages; i++) {
    const { items } = await (await pdf.getPage(i)).getTextContent();
    pages.push(
      items
        .map((item) => ('str' in item ? item.str : ''))
        .join(' ')
        .replace(/\s+/g, ' '),
    );
  }
  return pages;
}

/** The files a PDF carries, by name (ZUGFeRD: factur-x.xml). pdfjs 6 lists them, and gives each content apart. */
export async function pdfAttachments(data: Uint8Array): Promise<Record<string, string>> {
  const pdf = await getDocument({ data: new Uint8Array(data), verbosity: 0 }).promise;
  const files = ((await pdf.getAttachments()) ?? new Map()) as Map<string, { filename: string }>;
  const result: Record<string, string> = {};
  for (const [id, { filename }] of files) {
    const content = (await pdf.getAttachmentContent(id)) as Uint8Array;
    result[filename] = Buffer.from(content).toString('utf8');
  }
  return result;
}
