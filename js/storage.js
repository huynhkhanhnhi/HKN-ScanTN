(function () {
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
      schemaVersion: 3, theme: 'light', threshold: 0.19, donateQrDataUrl: '',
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
      structure: st, keys: normKeys,
      results: Array.isArray(ex.results) ? ex.results : []
    };
  }

  function loadState() {
    try {
      const raw = localStorage.getItem(window.HKN_CONFIG.storageKey);
      if (!raw) return createDefaultState();
      const parsed = JSON.parse(raw);
      const def = createDefaultState();
      return {
        schemaVersion: 3, theme: parsed.theme || def.theme,
        threshold: (typeof parsed.threshold === 'number' && parsed.threshold >= 0.08 && parsed.threshold <= 0.45) ? parsed.threshold : def.threshold,
        donateQrDataUrl: parsed.donateQrDataUrl || '',
        schoolName: parsed.schoolName || def.schoolName,
        classes: Array.isArray(parsed.classes) && parsed.classes.length ? parsed.classes : def.classes,
        customTemplates: Array.isArray(parsed.customTemplates) ? parsed.customTemplates : [],
        exams: Array.isArray(parsed.exams) && parsed.exams.length ? parsed.exams.map(normalizeExam) : def.exams
      };
    } catch (_) { return createDefaultState(); }
  }

  function saveState(state) {
    try {
      localStorage.setItem(window.HKN_CONFIG.storageKey, JSON.stringify(state));
    } catch (_) {
      try {
        for (const ex of state.exams || []) {
          for (const r of ex.results || []) {
            if (r.gradedImage) { delete r.gradedImage; localStorage.setItem(window.HKN_CONFIG.storageKey, JSON.stringify(state)); return; }
          }
        }
      } catch (e2) { console.error(e2); }
    }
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
    createDefaultExam, createDefaultState, normalizeExam, loadState, saveState,
    computeExamMaxTotal, gradeSubmission
  };
})();
