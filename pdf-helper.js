(function () {
  const WORKER_URLS = [
    'https://cdn.jsdelivr.net/npm/pdfjs-dist@3.11.174/build/pdf.worker.min.js',
    'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js'
  ];

  function ensurePdfJs() {
    if (typeof window.pdfjsLib === 'undefined') {
      throw new Error('Thư viện đọc PDF (PDF.js) chưa tải xong. Vui lòng kiểm tra kết nối mạng rồi thử lại.');
    }
    if (window.pdfjsLib.GlobalWorkerOptions && !window.pdfjsLib.GlobalWorkerOptions.workerSrc) {
      window.pdfjsLib.GlobalWorkerOptions.workerSrc = WORKER_URLS[0];
    }
    return window.pdfjsLib;
  }

  function isPdfFile(file) {
    if (!file) return false;
    const name = String(file.name || '').toLowerCase();
    const type = String(file.type || '').toLowerCase();
    return name.endsWith('.pdf') || type === 'application/pdf' || type.includes('pdf');
  }

  async function renderPdfPageToCanvas(pdfDoc, pageNum, targetMaxDim = 1800) {
    const page = await pdfDoc.getPage(pageNum);
    const vp1 = page.getViewport({ scale: 1 });
    const baseMax = Math.max(vp1.width, vp1.height) || 842;
    const scale = Math.max(1.5, Math.min(3.5, targetMaxDim / baseMax));
    const viewport = page.getViewport({ scale });

    const canvas = document.createElement('canvas');
    canvas.width = Math.round(viewport.width);
    canvas.height = Math.round(viewport.height);
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);

    await page.render({ canvasContext: ctx, viewport }).promise;
    if (page.cleanup) {
      try { page.cleanup(); } catch (_) {}
    }
    return canvas;
  }

  async function openPdfDocument(arrayBuffer) {
    const pdfjsLib = ensurePdfJs();
    const data = new Uint8Array(arrayBuffer);
    try {
      return await pdfjsLib.getDocument({ data }).promise;
    } catch (_) {
      // Fallback không dùng worker nếu trình duyệt di động hoặc CSP chặn worker CDN
      return await pdfjsLib.getDocument({ data, disableWorker: true }).promise;
    }
  }

  async function renderPdfFirstPage(file, targetMaxDim = 1600) {
    const buf = await file.arrayBuffer();
    const pdfDoc = await openPdfDocument(buf);
    const canvas = await renderPdfPageToCanvas(pdfDoc, 1, targetMaxDim);
    const numPages = pdfDoc.numPages || 1;
    if (pdfDoc.destroy) { try { await pdfDoc.destroy(); } catch (_) {} }
    return { canvas, numPages };
  }

  async function extractPdfPagesAsItems(file, opts = {}) {
    const maxPages = opts.maxPages || 120;
    const targetMaxDim = opts.targetMaxDim || 1800;
    const onProgress = typeof opts.onProgress === 'function' ? opts.onProgress : null;

    const buf = await file.arrayBuffer();
    const pdfDoc = await openPdfDocument(buf);
    const total = Math.min(pdfDoc.numPages || 1, maxPages);
    const baseName = String(file.name || 'Phieu.pdf').replace(/\.pdf$/i, '');
    const items = [];

    for (let p = 1; p <= total; p++) {
      if (onProgress) onProgress(p, total);
      const canvas = await renderPdfPageToCanvas(pdfDoc, p, targetMaxDim);
      items.push({
        isCanvasItem: true,
        name: total > 1 ? `${baseName} — Trang ${p}/${total}` : `${baseName}.pdf`,
        canvas
      });
    }
    if (pdfDoc.destroy) { try { await pdfDoc.destroy(); } catch (_) {} }
    return items;
  }

  window.HKNPdf = { isPdfFile, renderPdfFirstPage, extractPdfPagesAsItems };
})();
