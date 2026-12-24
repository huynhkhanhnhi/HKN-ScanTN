(function () {
  const DB_VERSION = 1;
  const STORE_KV = 'kv';
  const STORE_MEDIA = 'media';
  let dbPromise = null;
  let idbAvailable = typeof indexedDB !== 'undefined';

  const DEVICE_API_KEY_LS = 'hkn_scantn_device_api_key_v1';

  function loadDeviceApiKeyRecord() {
    try {
      const raw = localStorage.getItem(DEVICE_API_KEY_LS);
      if (!raw) return { key: '', savedAt: 0, verifiedModel: '', verifiedAt: 0 };
      const p = JSON.parse(raw);
      return {
        key: String((p && p.key) || '').trim(),
        savedAt: Number(p && p.savedAt) || 0,
        verifiedModel: String((p && p.verifiedModel) || '').trim(),
        verifiedAt: Number(p && p.verifiedAt) || 0
      };
    } catch (_) {
      return { key: '', savedAt: 0, verifiedModel: '', verifiedAt: 0 };
    }
  }

  function saveDeviceApiKey(rawKey, meta = {}) {
    const key = String(rawKey || '').trim();
    const prev = loadDeviceApiKeyRecord();
    const rec = key
      ? {
          key,
          savedAt: Date.now(),
          verifiedModel: meta.verifiedModel !== undefined ? String(meta.verifiedModel || '') : (prev.key === key ? prev.verifiedModel : ''),
          verifiedAt: meta.verifiedAt !== undefined ? Number(meta.verifiedAt || 0) : (prev.key === key ? prev.verifiedAt : 0)
        }
      : { key: '', savedAt: Date.now(), verifiedModel: '', verifiedAt: 0 };
    try {
      if (key) localStorage.setItem(DEVICE_API_KEY_LS, JSON.stringify(rec));
      else localStorage.removeItem(DEVICE_API_KEY_LS);
    } catch (_) {}
    idbPutBatch(STORE_KV, [['device_api_key', rec]]).catch(() => {});
    return rec;
  }

  async function loadDeviceApiKeyRecordAsync() {
    const lsRec = loadDeviceApiKeyRecord();
    let idbRec = null;
    try {
      const r = await idbGet(STORE_KV, 'device_api_key');
      if (r && typeof r === 'object') {
        idbRec = {
          key: String(r.key || '').trim(),
          savedAt: Number(r.savedAt) || 0,
          verifiedModel: String(r.verifiedModel || '').trim(),
          verifiedAt: Number(r.verifiedAt) || 0
        };
      }
    } catch (_) {}
    if (lsRec.key && idbRec && idbRec.key) {
      return (idbRec.savedAt > lsRec.savedAt) ? idbRec : lsRec;
    }
    if (lsRec.key) return lsRec;
    if (idbRec && idbRec.key) {
      try { localStorage.setItem(DEVICE_API_KEY_LS, JSON.stringify(idbRec)); } catch (_) {}
      return idbRec;
    }
    return lsRec;
  }

  function openDb() {
    if (!idbAvailable) return Promise.resolve(null);
    if (dbPromise) return dbPromise;
    dbPromise = new Promise((resolve) => {
      try {
        const dbName = (window.HKN_CONFIG && window.HKN_CONFIG.idbName) || 'HKN_ScanTN_DB_v31';
        const req = indexedDB.open(dbName, DB_VERSION);
        req.onupgradeneeded = (ev) => {
          const db = ev.target.result;
          if (!db.objectStoreNames.contains(STORE_KV)) db.createObjectStore(STORE_KV);
          if (!db.objectStoreNames.contains(STORE_MEDIA)) db.createObjectStore(STORE_MEDIA);
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => { idbAvailable = false; resolve(null); };
      } catch (_) {
        idbAvailable = false;
        resolve(null);
      }
    });
    return dbPromise;
  }

  function idbGet(storeName, key) {
    return openDb().then((db) => new Promise((resolve) => {
      if (!db) { resolve(undefined); return; }
      try {
        const tx = db.transaction(storeName, 'readonly');
        const req = tx.objectStore(storeName).get(key);
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => resolve(undefined);
      } catch (_) { resolve(undefined); }
    }));
  }

  function idbPutBatch(storeName, pairs) {
    return openDb().then((db) => new Promise((resolve) => {
      if (!db || !pairs.length) { resolve(false); return; }
      try {
        const tx = db.transaction(storeName, 'readwrite');
        const st = tx.objectStore(storeName);
        pairs.forEach(([k, v]) => {
          if (v !== undefined && v !== null) st.put(v, k);
        });
        tx.oncomplete = () => resolve(true);
        tx.onerror = () => resolve(false);
      } catch (_) { resolve(false); }
    }));
  }

  function idbGetAllMedia() {
    return openDb().then((db) => new Promise((resolve) => {
      if (!db) { resolve({}); return; }
      try {
        const tx = db.transaction(STORE_MEDIA, 'readonly');
        const st = tx.objectStore(STORE_MEDIA);
        const out = {};
        const cur = st.openCursor();
        cur.onsuccess = (ev) => {
          const cursor = ev.target.result;
          if (cursor) {
            out[cursor.key] = cursor.value;
            cursor.continue();
          } else {
            resolve(out);
          }
        };
        cur.onerror = () => resolve({});
      } catch (_) { resolve({}); }
    }));
  }

  function defaultP2Answers(n) {
    const out = [];
    const pats = [['Đ', 'S', 'Đ', 'S'], ['S', 'Đ', 'Đ', 'S'], ['Đ', 'Đ', 'S', 'S'], ['S', 'S', 'Đ', 'Đ']];
    for (let i = 0; i < n; i++) out.push([...pats[i % pats.length]]);
    return out;
  }

  function defaultP3Answers(n) {
    return ['12', '-3,5', '0,25', '2026', '4,5', '100', '15', '-2', '8,5', '0,5', '36', '99'].slice(0, n);
  }

  function createSampleKeys(p1Count = 18, p2Count = 4, p3Count = 6) {
    const p1a = 'ABCDABCDABCDABCDABCDABCDABCDABCDABCDABCD'.slice(0, p1Count).split('');
    const p1b = 'DCBADCBADCBADCBADCBADCBADCBADCBADCBADCBA'.slice(0, p1Count).split('');
    return [
      { code: '0001', p1: p1a, p2: defaultP2Answers(p2Count), p3: defaultP3Answers(p3Count) },
      { code: '0002', p1: p1b, p2: defaultP2Answers(p2Count).reverse(), p3: defaultP3Answers(p3Count) }
    ];
  }

  const DEFAULT_CLASSES = [{
    id: 'cls_default',
    name: 'Lớp mẫu CNTT cơ bản',
    students: [
      { id: '00025001', name: 'Nguyễn Văn An' },
      { id: '00025002', name: 'Trần Thị Bình' },
      { id: '00025003', name: 'Lê Hoàng Cường' },
      { id: '00025004', name: 'Phạm Minh Dũng' },
      { id: '00025005', name: 'Võ Thị Hoa' }
    ]
  }];

  function createDefaultExam() {
    return {
      id: 'exam_default',
      name: 'Kiểm tra mẫu — Chuẩn BGD 2025 (18-4-6)',
      templateId: 'tpl_bgd4',
      codeDigits: 4,
      sheetMode: 'full',
      classId: 'cls_default',
      createdDate: new Date().toISOString().slice(0, 10),
      structure: { p1Count: 18, p1Points: 4.5, p2Count: 4, p2Pts: [0.1, 0.25, 0.5, 1.0], p3Count: 6, p3Points: 1.5 },
      keys: createSampleKeys(18, 4, 6),
      results: []
    };
  }

  function createDefaultState() {
    return {
      schemaVersion: 4,
      updatedAt: 0,
      theme: 'light',
      threshold: 0.19,
      autoCapture: true,
      autoAiOcr: true,
      aiTeacherMode: true,
      advResultPopup: true,
      geminiApiKey: '',
      donateQrDataUrl: '',
      schoolName: 'TRUNG TÂM GDNN - GDTX',
      classes: JSON.parse(JSON.stringify(DEFAULT_CLASSES)),
      customTemplates: [],
      exams: [createDefaultExam()]
    };
  }

  function normalizeExam(ex) {
    const def = createDefaultExam();
    const st = Object.assign({}, def.structure, ex.structure || {});
    if (!Array.isArray(st.p2Pts) || st.p2Pts.length !== 4) st.p2Pts = [0.1, 0.25, 0.5, 1.0];
    const normKeys = (Array.isArray(ex.keys) ? ex.keys : []).map((k) => ({
      code: String(k.code || '0001'),
      p1: Array.isArray(k.p1) ? k.p1 : (Array.isArray(k.answers) ? k.answers : []),
      p2: Array.isArray(k.p2) ? k.p2 : defaultP2Answers(st.p2Count),
      p3: Array.isArray(k.p3) ? k.p3 : defaultP3Answers(st.p3Count)
    }));
    return {
      id: ex.id || ('exam_' + Date.now()),
      name: ex.name || 'Bài kiểm tra',
      templateId: ex.templateId || 'tpl_bgd4',
      codeDigits: Number(ex.codeDigits) === 3 ? 3 : 4,
      sheetMode: ex.sheetMode === 'cut' ? 'cut' : 'full',
      classId: ex.classId || '',
      createdDate: ex.createdDate || new Date().toISOString().slice(0, 10),
      structure: st,
      keys: normKeys,
      results: Array.isArray(ex.results) ? ex.results : []
    };
  }

  function normalizeStateObject(parsed) {
    const def = createDefaultState();
    if (!parsed || typeof parsed !== 'object') return def;
    const classes = Array.isArray(parsed.classes) && parsed.classes.length
      ? parsed.classes.map((c, i) => ({
          id: c.id || ('cls_' + Date.now() + '_' + i),
          name: String(c.name || `Lớp ${i + 1}`),
          students: Array.isArray(c.students) ? c.students.map((s) => ({
            id: String(s.id ?? '').trim(),
            name: String(s.name ?? '').trim()
          })).filter((s) => s.id || s.name) : []
        }))
      : def.classes;

    return {
      schemaVersion: 4,
      updatedAt: Number(parsed.updatedAt) || 0,
      theme: parsed.theme || def.theme,
      threshold: (typeof parsed.threshold === 'number' && parsed.threshold >= 0.08 && parsed.threshold <= 0.45) ? parsed.threshold : def.threshold,
      autoCapture: parsed.autoCapture !== false,
      autoAiOcr: parsed.autoAiOcr !== false,
      aiTeacherMode: parsed.aiTeacherMode !== false,
      advResultPopup: parsed.advResultPopup !== false && parsed.tnResultPopup !== false,
      geminiApiKey: String(parsed.geminiApiKey || '').trim(),
      donateQrDataUrl: parsed.donateQrDataUrl || '',
      donateQrKey: parsed.donateQrKey || '',
      schoolName: parsed.schoolName || def.schoolName,
      classes,
      customTemplates: Array.isArray(parsed.customTemplates) ? parsed.customTemplates.map((t) => {
        const copy = Object.assign({}, t);
        if (/mau\s*giay\s*lam\s*bai\s*trung\s*cap/i.test(String(copy.name || ''))) {
          copy.name = 'Mẫu Trung Cấp Công nghệ và Du Lịch';
        }
        return copy;
      }) : [],
      exams: Array.isArray(parsed.exams) && parsed.exams.length ? parsed.exams.map(normalizeExam) : def.exams
    };
  }

  function loadState() {
    let s;
    try {
      const raw = localStorage.getItem(window.HKN_CONFIG.storageKey);
      s = raw ? normalizeStateObject(JSON.parse(raw)) : createDefaultState();
    } catch (_) {
      s = createDefaultState();
    }
    const devRec = loadDeviceApiKeyRecord();
    if (!s.geminiApiKey && devRec.key) s.geminiApiKey = devRec.key;
    else if (s.geminiApiKey && !devRec.key) saveDeviceApiKey(s.geminiApiKey);
    return s;
  }

  // Tách ảnh nặng (base64) ra IndexedDB để localStorage luôn siêu nhẹ (<200KB),
  // không bao giờ bị tràn bộ nhớ làm mất danh sách lớp hay xóa mất ảnh thư viện trên điện thoại!
  function buildLightCopyAndMediaPairs(state) {
    const mediaPairs = [];
    const light = {
      schemaVersion: 4,
      updatedAt: state.updatedAt || Date.now(),
      theme: state.theme,
      threshold: state.threshold,
      autoCapture: state.autoCapture !== false,
      autoAiOcr: state.autoAiOcr !== false,
      aiTeacherMode: state.aiTeacherMode !== false,
      advResultPopup: state.advResultPopup !== false,
      geminiApiKey: String(state.geminiApiKey || '').trim(),
      schoolName: state.schoolName,
      donateQrDataUrl: '',
      donateQrKey: '',
      classes: state.classes || [],
      customTemplates: (state.customTemplates || []).map((t) => {
        const copy = Object.assign({}, t);
        if (copy.previewImg && String(copy.previewImg).startsWith('data:')) {
          const mKey = 'tpl_' + copy.id;
          mediaPairs.push([mKey, copy.previewImg]);
          copy.previewImgKey = mKey;
          copy.previewImg = '';
        }
        return copy;
      }),
      exams: (state.exams || []).map((ex) => Object.assign({}, ex, {
        results: (ex.results || []).map((r) => {
          const rCopy = Object.assign({}, r);
          if (rCopy.gradedImage && String(rCopy.gradedImage).startsWith('data:')) {
            const mKey = 'res_' + (rCopy.uid || (rCopy.studentId + '_' + Date.now()));
            mediaPairs.push([mKey, rCopy.gradedImage]);
            rCopy.gradedImageKey = mKey;
            rCopy.gradedImage = '';
          }
          return rCopy;
        })
      }))
    };

    if (state.donateQrDataUrl && String(state.donateQrDataUrl).startsWith('data:')) {
      mediaPairs.push(['donate_qr', state.donateQrDataUrl]);
      light.donateQrKey = 'donate_qr';
    }
    return { light, mediaPairs };
  }

  function attachMediaToState(stateObj, mediaMap) {
    if (!mediaMap || typeof mediaMap !== 'object') return stateObj;
    if (!stateObj.donateQrDataUrl && stateObj.donateQrKey && mediaMap[stateObj.donateQrKey]) {
      stateObj.donateQrDataUrl = mediaMap[stateObj.donateQrKey];
    }
    (stateObj.customTemplates || []).forEach((t) => {
      if (!t.previewImg && t.previewImgKey && mediaMap[t.previewImgKey]) {
        t.previewImg = mediaMap[t.previewImgKey];
      }
    });
    (stateObj.exams || []).forEach((ex) => {
      (ex.results || []).forEach((r) => {
        if (!r.gradedImage && r.gradedImageKey && mediaMap[r.gradedImageKey]) {
          r.gradedImage = mediaMap[r.gradedImageKey];
        }
      });
    });
    return stateObj;
  }

  function saveState(state) {
    state.updatedAt = Date.now();
    const { light, mediaPairs } = buildLightCopyAndMediaPairs(state);

    // 1. Lưu bản nhẹ (đủ 100% lớp học, đáp án, điểm số) vào localStorage tức thì
    let lsOk = false;
    try {
      localStorage.setItem(window.HKN_CONFIG.storageKey, JSON.stringify(light));
      lsOk = true;
    } catch (e1) {
      console.warn('[HKNStorage] localStorage full, fallback to IndexedDB:', e1);
    }

    // 2. Lưu song song toàn bộ dữ liệu + ảnh nặng vào IndexedDB bền vững trên di động
    const p1 = idbPutBatch(STORE_KV, [['app_state', light]]);
    const p2 = idbPutBatch(STORE_MEDIA, mediaPairs);
    return Promise.all([p1, p2]).then(([ok1]) => ({ lsOk, idbOk: ok1 }));
  }

  async function hydrateStateAsync(initialState) {
    const [idbStateRaw, mediaMap] = await Promise.all([
      idbGet(STORE_KV, 'app_state'),
      idbGetAllMedia()
    ]);

    let chosen = initialState;
    if (idbStateRaw) {
      const normIdb = normalizeStateObject(idbStateRaw);
      // Ưu tiên bản có mốc updatedAt mới hơn (tránh trường hợp Safari/Mobile xóa localStorage nhưng IndexedDB vẫn còn nguyên!)
      if ((normIdb.updatedAt || 0) >= (initialState.updatedAt || 0)) {
        chosen = normIdb;
      }
    }
    attachMediaToState(chosen, mediaMap);

    // Bảo vệ 3 lớp mã API Key riêng theo thiết bị (không bao giờ mất khi đóng app hay cập nhật bản mới)
    const devRec = await loadDeviceApiKeyRecordAsync();
    if (!chosen.geminiApiKey && devRec && devRec.key) {
      chosen.geminiApiKey = devRec.key;
    } else if (chosen.geminiApiKey && (!devRec || devRec.key !== chosen.geminiApiKey)) {
      saveDeviceApiKey(chosen.geminiApiKey);
    }

    // Đồng bộ ngược lại lần đầu nếu dữ liệu cũ từ v3.0.0 còn nằm trong localStorage
    if (!idbStateRaw && chosen) {
      saveState(chosen);
    }
    return { state: chosen, idbActive: idbAvailable };
  }

  function computeExamMaxTotal(st) {
    const p1 = st.p1Count > 0 ? Number(st.p1Points || 0) : 0;
    const p2 = st.p2Count > 0 ? Number(st.p2Count) * Number((st.p2Pts && st.p2Pts[3]) || 0) : 0;
    const p3 = st.p3Count > 0 ? Number(st.p3Points || 0) : 0;
    return Math.round((p1 + p2 + p3) * 1000) / 1000;
  }

  function gradeSubmission(structure, key, studentAns) {
    let p1Correct = 0;
    const p1Total = structure.p1Count || 0;
    for (let i = 0; i < p1Total; i++) {
      const a = String((studentAns.p1 && studentAns.p1[i]) || '').toUpperCase();
      const k = String((key.p1 && key.p1[i]) || '').toUpperCase();
      if (a && k && a === k) p1Correct++;
    }
    const p1Score = p1Total > 0 ? (p1Correct / p1Total) * Number(structure.p1Points || 0) : 0;

    let p2Score = 0, p2SubCorrect = 0;
    const p2Total = structure.p2Count || 0;
    const ptsArr = structure.p2Pts || [0.1, 0.25, 0.5, 1.0];
    const p2Details = [];
    for (let q = 0; q < p2Total; q++) {
      const stuQ = (studentAns.p2 && studentAns.p2[q]) || ['', '', '', ''];
      const keyQ = (key.p2 && key.p2[q]) || ['', '', '', ''];
      let rightSub = 0;
      for (let s = 0; s < 4; s++) if (stuQ[s] && keyQ[s] && stuQ[s] === keyQ[s]) rightSub++;
      p2SubCorrect += rightSub;
      const qPts = rightSub > 0 ? Number(ptsArr[rightSub - 1] || 0) : 0;
      p2Score += qPts;
      p2Details.push({ rightSub, qPts });
    }

    const normNum = (val) => {
      let s = String(val || '').trim().replace(/\s+/g, '').replace(/\./g, ',');
      if (!s) return '';
      if (s.includes(',')) s = s.replace(/0+$/, '').replace(/,$/, '');
      return s;
    };
    let p3Correct = 0;
    const p3Total = structure.p3Count || 0;
    for (let i = 0; i < p3Total; i++) {
      const a = normNum(studentAns.p3 && studentAns.p3[i]);
      const k = normNum(key.p3 && key.p3[i]);
      if (a && k && a === k) p3Correct++;
    }
    const p3Score = p3Total > 0 ? (p3Correct / p3Total) * Number(structure.p3Points || 0) : 0;

    return {
      p1Correct, p1Total, p1Score: Math.round(p1Score * 100) / 100,
      p2SubCorrect, p2Total, p2Score: Math.round(p2Score * 100) / 100, p2Details,
      p3Correct, p3Total, p3Score: Math.round(p3Score * 100) / 100,
      totalScore: Math.round((p1Score + p2Score + p3Score) * 100) / 100
    };
  }

  window.HKNStorage = {
    DEFAULT_CLASSES, createSampleKeys, defaultP2Answers, defaultP3Answers,
    createDefaultExam, createDefaultState, normalizeExam, normalizeStateObject,
    loadState, hydrateStateAsync, saveState,
    saveDeviceApiKey, loadDeviceApiKeyRecord, loadDeviceApiKeyRecordAsync,
    computeExamMaxTotal, gradeSubmission
  };
})();
