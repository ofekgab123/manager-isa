/**
 * What a browser gets on a label link: the pages of the PDF with a button that opens the phone's
 * print window. Phones cannot print an embedded PDF, so the pages are drawn as images first.
 * On iPhone the button opens the share sheet with the PDF instead.
 */
const PDFJS = 'https://cdn.jsdelivr.net/npm/pdfjs-dist@4.10.38';

/** A browser opening the link gets the page; anything else, and `?raw=1`, gets the file itself. */
export function wantsLabelPage(req) {
  return req.query?.raw == null && String(req.headers?.accept || '').includes('text/html');
}

export const LABEL_PAGE_HTML = `<!DOCTYPE html>
<html lang="he" dir="rtl">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>תווית להדפסה</title>
<style>
  body { margin: 0; background: #f1f5f9; font-family: system-ui, sans-serif; text-align: center; }
  .bar { position: sticky; top: 0; padding: 8px; background: #fff; box-shadow: 0 1px 4px rgba(0,0,0,.12); }
  button { width: 44px; height: 44px; padding: 11px; color: #fff; background: #4f46e5; border: 0; border-radius: 50%; }
  button svg { display: block; width: 100%; height: 100%; }
  button:disabled { opacity: .5; }
  #pages a { display: block; margin-top: 24px; color: #4f46e5; }
  #pages img { display: block; width: calc(100% - 24px); max-width: 600px; margin: 12px auto; background: #fff; }
  @page { margin: 0; }
  @media print {
    body { background: #fff; }
    .bar { display: none; }
    #pages img { width: 100%; max-width: none; max-height: 100vh; object-fit: contain; margin: 0; break-after: page; }
    #pages img:last-child { break-after: auto; }
  }
</style>
</head>
<body>
<div class="bar">
  <button id="print" type="button" aria-label="הדפסה" title="הדפסה" disabled>
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
      <path d="M6 9V2h12v7M6 18H4a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-2"/>
      <path d="M6 14h12v8H6z"/>
    </svg>
  </button>
</div>
<div id="pages"></div>
<script type="module">
  const button = document.getElementById('print');
  const raw = location.pathname + '?raw=1';
  // iPhone in-app browsers ignore window.print(), so there the file goes to the share sheet, which has "Print"
  const ios = /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.userAgent.includes('Mac') && navigator.maxTouchPoints > 1);
  let file;
  button.addEventListener('click', async () => {
    if (file) {
      try {
        await navigator.share({ files: [file] });
        return;
      } catch (err) {
        if (err.name === 'AbortError') return;
        console.error(err);
      }
    }
    window.print();
  });
  try {
    const pdfjs = await import('${PDFJS}/legacy/build/pdf.min.mjs');
    pdfjs.GlobalWorkerOptions.workerSrc = '${PDFJS}/legacy/build/pdf.worker.min.mjs';
    const pdf = await pdfjs.getDocument({
      url: raw,
      isEvalSupported: false,
      cMapUrl: '${PDFJS}/cmaps/',
      cMapPacked: true,
      standardFontDataUrl: '${PDFJS}/standard_fonts/',
    }).promise;
    for (let n = 1; n <= pdf.numPages; n += 1) {
      const page = await pdf.getPage(n);
      // About 1600px wide: sharp enough for barcodes without running a phone out of memory
      const viewport = page.getViewport({ scale: 1600 / page.getViewport({ scale: 1 }).width });
      const canvas = document.createElement('canvas');
      canvas.width = viewport.width;
      canvas.height = viewport.height;
      await page.render({ canvasContext: canvas.getContext('2d'), viewport, intent: 'print' }).promise;
      const img = new Image();
      img.src = canvas.toDataURL('image/png');
      img.alt = 'עמוד ' + n;
      await img.decode();
      document.getElementById('pages').appendChild(img);
    }
    if (ios) {
      const candidate = new File([await pdf.getData()], 'label.pdf', { type: 'application/pdf' });
      if (navigator.canShare?.({ files: [candidate] })) file = candidate;
    }
    button.disabled = false;
  } catch (err) {
    console.error(err);
    // Only when the pages cannot be drawn, so the driver is not left without the label
    const link = document.createElement('a');
    link.href = raw;
    link.textContent = 'לא הצלחנו להציג את התווית. לפתיחת הקובץ';
    document.getElementById('pages').appendChild(link);
  }
</script>
</body>
</html>`;
