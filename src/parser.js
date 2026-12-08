export async function parseFile(type, content) {
  if (type !== 'pdf') {
    const text = new TextDecoder('utf-8', { fatal: true }).decode(content);
    if (!text.trim()) throw new Error('No extractable text');
    return [{ page: null, text }];
  }
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const task = pdfjs.getDocument({
    data: new Uint8Array(content),
    isEvalSupported: false,
    useSystemFonts: false,
    disableFontFace: true,
  });
  try {
    const pdf = await task.promise;
    if (pdf.numPages > 300) throw new Error('PDF exceeds 300 pages');
    const pages = [];
    for (let i = 1; i <= pdf.numPages; i++) {
      const p = await pdf.getPage(i);
      const c = await p.getTextContent();
      pages.push({ page: i, text: c.items.map((x) => x.str ?? '').join(' ') });
      p.cleanup();
    }
    if (!pages.some((p) => p.text.trim()))
      throw new Error('Scanned PDF or no extractable text; OCR is not supported');
    return pages;
  } finally {
    await task.destroy();
  }
}
