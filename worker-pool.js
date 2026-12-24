(function () {
  const isMobile = /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent || '') || (typeof window !== 'undefined' && window.innerWidth <= 768);
  const hwCores = Math.max(1, Number(navigator.hardwareConcurrency) || 2);
  const maxWorkers = isMobile ? Math.min(2, hwCores) : Math.min(4, Math.max(2, Math.floor(hwCores / 2)));
  const maxAiConcurrency = isMobile ? 2 : 3;

  // Mã Worker chạy ngoài luồng chính (dùng Blob URL nên chạy được cả GitHub Pages HTTPS lẫn file:// và Tauri!)
  const WORKER_SCRIPT = `
    self.onmessage = function (ev) {
      const msg = ev.data || {};
      const { id, type, width, height, buffer } = msg;
      try {
        if (type === 'headerPixels') {
          const sd = new Uint8ClampedArray(buffer);
          const cw = width, ch = height;
          const rSamp = [], gSamp = [], bSamp = [];
          for (let i = 0; i < sd.length; i += 48) {
            rSamp.push(sd[i]); gSamp.push(sd[i + 1]); bSamp.push(sd[i + 2]);
          }
          rSamp.sort((a, b) => a - b); gSamp.sort((a, b) => a - b); bSamp.sort((a, b) => a - b);
          const pIdx = Math.min(rSamp.length - 1, Math.floor(rSamp.length * 0.78));
          const pR = Math.max(60, rSamp[pIdx] || 220);
          const pG = Math.max(60, gSamp[pIdx] || 220);
          const pB = Math.max(60, bSamp[pIdx] || 220);
          const fR = 242 / pR, fG = 242 / pG, fB = 242 / pB;

          const gd = new Uint8ClampedArray(sd.length);
          const pd = new Uint8ClampedArray(sd.length);
          let penPixels = 0;
          const totalPixels = cw * ch;

          for (let i = 0; i < sd.length; i += 4) {
            const wbR = Math.min(255, sd[i] * fR);
            const wbG = Math.min(255, sd[i + 1] * fG);
            const wbB = Math.min(255, sd[i + 2] * fB);
            const lum = 0.299 * wbR + 0.587 * wbG + 0.114 * wbB;
            const maxC = wbR > wbG ? (wbR > wbB ? wbR : wbB) : (wbG > wbB ? wbG : wbB);
            const minC = wbR < wbG ? (wbR < wbB ? wbR : wbB) : (wbG < wbB ? wbG : wbB);
            const chroma = maxC - minC;

            const enh = lum < 178 ? Math.max(0, (lum - 30) * 1.18) : 255;
            gd[i] = gd[i + 1] = gd[i + 2] = enh; gd[i + 3] = 255;

            const blueLead = wbB - wbR;
            const isColoredPen = (blueLead >= 15 && lum < 224) || (chroma >= 24 && lum < 212);
            if (isColoredPen) {
              penPixels++;
              const strength = Math.max(chroma, blueLead * 1.2);
              const v = Math.max(0, Math.min(220, 215 - strength * 3.6));
              pd[i] = pd[i + 1] = pd[i + 2] = v;
            } else {
              pd[i] = pd[i + 1] = pd[i + 2] = 255;
            }
            pd[i + 3] = 255;
          }

          // Làm dày nhẹ 1px nét bút bi để OCR đọc chữ viết tay mảnh rõ ràng hơn
          const dil = new Uint8ClampedArray(pd);
          for (let y = 1; y < ch - 1; y++) {
            const row = y * cw;
            for (let x = 1; x < cw - 1; x++) {
              const idx = (row + x) * 4;
              if (pd[idx] < 210) continue;
              const m = Math.min(pd[idx - 4], pd[idx + 4], pd[idx - cw * 4], pd[idx + cw * 4]);
              if (m < 195) {
                const blend = Math.min(245, Math.round(m + 35));
                dil[idx] = dil[idx + 1] = dil[idx + 2] = blend;
              }
            }
          }

          self.postMessage({
            id, ok: true,
            grayBuffer: gd.buffer,
            penBuffer: dil.buffer,
            hasColoredPenInk: (penPixels / Math.max(1, totalPixels)) >= 0.002
          }, [gd.buffer, dil.buffer]);
          return;
        }
        self.postMessage({ id, ok: false, error: 'Unknown worker task' });
      } catch (err) {
        self.postMessage({ id, ok: false, error: String(err && err.message || err) });
      }
    };
  `;

  let workers = [];
  let workerBlobUrl = '';
  let workersReady = false;
  let workersFailed = false;
  let jobIdSeq = 1;
  const pendingJobs = new Map();
  const workerQueue = [];

  function initWorkersIfNeeded() {
    if (workersReady || workersFailed || typeof Worker === 'undefined' || typeof Blob === 'undefined') return;
    try {
      const blob = new Blob([WORKER_SCRIPT], { type: 'application/javascript' });
      workerBlobUrl = URL.createObjectURL(blob);
      for (let i = 0; i < maxWorkers; i++) {
        const w = new Worker(workerBlobUrl);
        const slot = { worker: w, busy: false };
        w.onmessage = (ev) => {
          const msg = ev.data || {};
          slot.busy = false;
          const job = pendingJobs.get(msg.id);
          if (job) {
            pendingJobs.delete(msg.id);
            if (msg.ok) job.resolve(msg);
            else job.reject(new Error(msg.error || 'Worker error'));
          }
          drainWorkerQueue();
        };
        w.onerror = () => {
          slot.busy = false;
          workersFailed = true;
        };
        workers.push(slot);
      }
      workersReady = workers.length > 0;
    } catch (_) {
      workersFailed = true;
      workers = [];
    }
  }

  function drainWorkerQueue() {
    if (!workerQueue.length) return;
    const free = workers.find((s) => !s.busy);
    if (!free) return;
    const next = workerQueue.shift();
    free.busy = true;
    pendingJobs.set(next.id, { resolve: next.resolve, reject: next.reject });
    try {
      free.worker.postMessage(next.payload, next.transfer || []);
    } catch (err) {
      free.busy = false;
      pendingJobs.delete(next.id);
      next.reject(err);
      drainWorkerQueue();
    }
  }

  function processHeaderPixelsMainThread(sd, cw, ch) {
    const rSamp = [], gSamp = [], bSamp = [];
    for (let i = 0; i < sd.length; i += 48) {
      rSamp.push(sd[i]); gSamp.push(sd[i + 1]); bSamp.push(sd[i + 2]);
    }
    rSamp.sort((a, b) => a - b); gSamp.sort((a, b) => a - b); bSamp.sort((a, b) => a - b);
    const pIdx = Math.min(rSamp.length - 1, Math.floor(rSamp.length * 0.78));
    const pR = Math.max(60, rSamp[pIdx] || 220);
    const pG = Math.max(60, gSamp[pIdx] || 220);
    const pB = Math.max(60, bSamp[pIdx] || 220);
    const fR = 242 / pR, fG = 242 / pG, fB = 242 / pB;

    const gd = new Uint8ClampedArray(sd.length);
    const pd = new Uint8ClampedArray(sd.length);
    let penPixels = 0;
    const totalPixels = cw * ch;

    for (let i = 0; i < sd.length; i += 4) {
      const wbR = Math.min(255, sd[i] * fR);
      const wbG = Math.min(255, sd[i + 1] * fG);
      const wbB = Math.min(255, sd[i + 2] * fB);
      const lum = 0.299 * wbR + 0.587 * wbG + 0.114 * wbB;
      const maxC = wbR > wbG ? (wbR > wbB ? wbR : wbB) : (wbG > wbB ? wbG : wbB);
      const minC = wbR < wbG ? (wbR < wbB ? wbR : wbB) : (wbG < wbB ? wbG : wbB);
      const chroma = maxC - minC;

      const enh = lum < 178 ? Math.max(0, (lum - 30) * 1.18) : 255;
      gd[i] = gd[i + 1] = gd[i + 2] = enh; gd[i + 3] = 255;

      const blueLead = wbB - wbR;
      const isColoredPen = (blueLead >= 15 && lum < 224) || (chroma >= 24 && lum < 212);
      if (isColoredPen) {
        penPixels++;
        const strength = Math.max(chroma, blueLead * 1.2);
        const v = Math.max(0, Math.min(220, 215 - strength * 3.6));
        pd[i] = pd[i + 1] = pd[i + 2] = v;
      } else {
        pd[i] = pd[i + 1] = pd[i + 2] = 255;
      }
      pd[i + 3] = 255;
    }

    const dil = new Uint8ClampedArray(pd);
    for (let y = 1; y < ch - 1; y++) {
      const row = y * cw;
      for (let x = 1; x < cw - 1; x++) {
        const idx = (row + x) * 4;
        if (pd[idx] < 210) continue;
        const m = Math.min(pd[idx - 4], pd[idx + 4], pd[idx - cw * 4], pd[idx + cw * 4]);
        if (m < 195) {
          const blend = Math.min(245, Math.round(m + 35));
          dil[idx] = dil[idx + 1] = dil[idx + 2] = blend;
        }
      }
    }

    return {
      grayData: gd,
      penData: dil,
      hasColoredPenInk: (penPixels / Math.max(1, totalPixels)) >= 0.002
    };
  }

  async function processHeaderPixelsAsync(rgbaUint8Clamped, width, height) {
    initWorkersIfNeeded();
    if (!workersReady || workersFailed) {
      return processHeaderPixelsMainThread(rgbaUint8Clamped, width, height);
    }
    try {
      const copy = new Uint8ClampedArray(rgbaUint8Clamped);
      const id = jobIdSeq++;
      const res = await new Promise((resolve, reject) => {
        workerQueue.push({
          id,
          payload: { id, type: 'headerPixels', width, height, buffer: copy.buffer },
          transfer: [copy.buffer],
          resolve,
          reject
        });
        drainWorkerQueue();
      });
      return {
        grayData: new Uint8ClampedArray(res.grayBuffer),
        penData: new Uint8ClampedArray(res.penBuffer),
        hasColoredPenInk: Boolean(res.hasColoredPenInk)
      };
    } catch (_) {
      return processHeaderPixelsMainThread(rgbaUint8Clamped, width, height);
    }
  }

  // Hàng đợi AI song song giới hạn luồng (tránh nghẽn đường truyền và tránh lỗi 429 khi chấm hàng loạt)
  let activeAiCount = 0;
  const aiWaitQueue = [];

  function pumpAiQueue() {
    while (activeAiCount < maxAiConcurrency && aiWaitQueue.length) {
      const item = aiWaitQueue.shift();
      activeAiCount++;
      Promise.resolve()
        .then(() => item.fn())
        .then((val) => { activeAiCount--; pumpAiQueue(); item.resolve(val); })
        .catch((err) => { activeAiCount--; pumpAiQueue(); item.reject(err); });
    }
  }

  function runAiTaskQueued(fn, priority = false) {
    return new Promise((resolve, reject) => {
      if (priority) aiWaitQueue.unshift({ fn, resolve, reject });
      else aiWaitQueue.push({ fn, resolve, reject });
      pumpAiQueue();
    });
  }

  async function requestPersistentStorageAndEstimate() {
    let persisted = false, quotaMB = 0, usageMB = 0;
    try {
      if (navigator.storage && navigator.storage.persist) {
        persisted = await navigator.storage.persist();
      }
      if (navigator.storage && navigator.storage.estimate) {
        const est = await navigator.storage.estimate();
        quotaMB = Math.round((est.quota || 0) / (1024 * 1024));
        usageMB = Math.round(((est.usage || 0) / (1024 * 1024)) * 10) / 10;
      }
    } catch (_) {}
    return { persisted, quotaMB, usageMB };
  }

  function getInfo() {
    initWorkersIfNeeded();
    return {
      isMobile,
      hardwareConcurrency: hwCores,
      workerCount: workersReady ? workers.length : 1,
      mode: workersReady ? 'workers' : 'main-thread',
      maxAiConcurrency
    };
  }

  window.HKNWorkerPool = {
    getInfo,
    processHeaderPixelsAsync,
    runAiTaskQueued,
    requestPersistentStorageAndEstimate
  };
})();
