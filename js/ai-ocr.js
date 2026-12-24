(function () {
  let tessWorkerPromise = null;
  let tessDigitWorkerPromise = null;

  const BOILERPLATE_PHRASES = [
    'truong trung cap', 'cong nghe va du lich', 'cong nghe', 'du lich',
    'giay lam bai kiem tra', 'giay lam bai', 'phieu tra loi trac nghiem',
    'kiem tra ket thuc mo dun', 'ket thuc mo dun', 'thiet ke do hoa', 'corel draw', 'corel',
    'ho va ten thi sinh', 'ho va ten hoc vien', 'ho va ten hoc sinh', 'ho va ten', 'ho ten',
    'thi sinh luu y', 'giu cho phieu phang', 'khong boi ban', 'tay xoa',
    'khong ghi de len cac o vuong den', 'ghi day du', 'cac muc theo huong dan',
    'dung but to dam', 'to kin mot o tron', 'tuong ung voi ma de thi',
    'chu ky giam khao', 'giam khao', 'giam thi', 'diem bang chu', 'diem bang so',
    'diem trac nghiem', 'diem tu luan', 'ma phach', 'so to', 'ma de thi', 'ma de',
    'so bao danh', 'hoi dong thi', 'phong thi so', 'chu ky cua thi sinh',
    'ngay sinh', 'nam nu', 'trung tam gdnn', 'gdtx', 'phan i', 'phan ii', 'phan iii',
    'mon thi', 'bai thi', 'ky thi', 'ngay thi', 'thi sinh'
  ];

  const COMMON_VN_SURNAMES = new Set([
    'nguyen', 'tran', 'le', 'pham', 'hoang', 'huynh', 'phan', 'vu', 'vo', 'dang',
    'bui', 'do', 'ho', 'ngo', 'duong', 'ly', 'dinh', 'doan', 'lam', 'trinh',
    'truong', 'cao', 'thai', 'ta', 'ha', 'luong', 'chau', 'mai', 'to', 'quach',
    'tang', 'kieu', 'luu', 'chu', 'la', 'ton', 'diep', 'dao', 'vuong'
  ]);

  const VN_SYLLABLE_RE = /^(?:ngh|ng|nh|ch|tr|th|ph|kh|gh|gi|qu|[bcdghklmnpqrstvx])?[aeiouy]{1,3}(?:ng|nh|ch|[cmnpt])?$/;
  const BAD_CLUSTERS_RE = /(?:[fjwz]|thw|fr|lg|vq|xz|br|cr|dr|gr|pr|bl|cl|fl|gl|pl|sl|st|sp|sk|vv|vw|([a-z])\1\1)/;

  function removeDiacritics(str) {
    return String(str || '')
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/đ/g, 'd')
      .replace(/Đ/g, 'D')
      .toLowerCase()
      .replace(/[^a-z0-9\s]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  }

  function removeDiacriticsKeepCase(str) {
    return String(str || '')
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/đ/g, 'd')
      .replace(/Đ/g, 'D');
  }

  // BỘ LỌC CHỐNG CHỮ RÁC (GIBBERISH GATE):
  // Loại bỏ triệt để chuỗi OCR lỗi kiểu "tov Lg, FR VoovovT hud thw" trước khi ghi vào ô Họ và tên!
  function isPlausibleVietnameseName(raw) {
    const s = String(raw || '').trim();
    if (s.length < 4 || s.length > 56) return false;
    if (/[,;:!@#$%^&*()_=+<>?/\\|~\d]/.test(s)) return false;

    const tokens = s.split(/\s+/).filter(Boolean);
    if (tokens.length < 2 || tokens.length > 7) return false;

    let validSyllables = 0;
    let hasKnownSurname = false;
    for (const tok of tokens) {
      const asc = removeDiacriticsKeepCase(tok);
      // Chặn chữ hoa lộn xộn giữa từ như "VoovovT", "aBc", "hUy"
      if (asc.length >= 2) {
        const isAllUp = asc === asc.toUpperCase();
        const isAllLow = asc === asc.toLowerCase();
        const isTitle = asc[0] === asc[0].toUpperCase() && asc.slice(1) === asc.slice(1).toLowerCase();
        if (!isAllUp && !isAllLow && !isTitle) return false;
      }
      const norm = asc.toLowerCase();
      if (norm.length < 1 || norm.length > 8) return false;
      if (BAD_CLUSTERS_RE.test(norm)) return false;
      if (COMMON_VN_SURNAMES.has(norm)) hasKnownSurname = true;
      if (VN_SYLLABLE_RE.test(norm)) validSyllables++;
    }

    const ratio = validSyllables / tokens.length;
    if (ratio < 0.75 || validSyllables < 2) return false;
    // Nếu không có dấu tiếng Việt và cũng không có họ quen thuộc -> đòi hỏi 100% âm tiết tiếng Việt chuẩn
    const hasVnDiacritic = /[àáảãạăắằẳẵặâấầẩẫậèéẻẽẹêếềểễệìíỉĩịòóỏõọôốồổỗộơớờởỡợùúủũụưứừửữựỳýỷỹỵđ]/i.test(s);
    if (!hasVnDiacritic && !hasKnownSurname && ratio < 1.0) return false;
    return true;
  }

  function stripBoilerplate(rawText) {
    let clean = removeDiacritics(rawText);
    BOILERPLATE_PHRASES.forEach((bp) => {
      clean = clean.replace(new RegExp('\\b' + bp.replace(/\s+/g, '\\s+') + '\\b', 'g'), ' ');
    });
    clean = clean.replace(/\b\d+[a-z]+\d*\b/g, ' ').replace(/\b\d+\b/g, ' ');
    return clean.replace(/\s+/g, ' ').trim();
  }

  function levenshtein(a, b) {
    const m = a.length, n = b.length;
    if (!m) return n;
    if (!n) return m;
    const dp = Array.from({ length: m + 1 }, () => new Int32Array(n + 1));
    for (let i = 0; i <= m; i++) dp[i][0] = i;
    for (let j = 0; j <= n; j++) dp[0][j] = j;
    for (let i = 1; i <= m; i++) {
      for (let j = 1; j <= n; j++) {
        const cost = a[i - 1] === b[j - 1] ? 0 : 1;
        dp[i][j] = Math.min(dp[i - 1][j] + 1, dp[i][j - 1] + 1, dp[i - 1][j - 1] + cost);
      }
    }
    return dp[m][n];
  }

  function tokenSim(a, b) {
    if (!a || !b) return 0;
    if (a === b) return 1.0;
    const maxL = Math.max(a.length, b.length);
    if (maxL <= 2) return a === b ? 1 : 0;
    return Math.max(0, 1 - levenshtein(a, b) / maxL);
  }

  // Tập từ trùng với chữ in sẵn trên phiếu thi -> không cho phép ghép ngẫu nhiên các từ này thành tên học viên!
  const PRINTED_OVERLAP_WORDS = new Set([
    'thi', 'tra', 'ho', 'ten', 'so', 'ma', 'de', 'lop', 'bai', 'mon', 'nam', 'nu',
    'to', 'sinh', 'giam', 'kiem', 'giay', 'lam', 'phach', 'diem', 'chu', 'tu', 'luan',
    'cong', 'nghe', 'du', 'lich', 'truong', 'trung', 'cap', 'mo', 'dun', 'co', 'va', 'no'
  ]);

  // So khớp tên tiếng Việt THEO ĐÚNG THỨ TỰ TRÁI->PHẢI & CHỐNG TRÙNG CHỮ IN SẴN:
  // Chấm dứt 100% lỗi ghép chữ in ("KIỂM TRA" + "Giám thị" + "MÔ") thành "Trần Thị Nở"!
  function strictVietnameseNameScore(extractedPhrase, candidateName) {
    const phrase = stripBoilerplate(extractedPhrase);
    const cand = removeDiacritics(candidateName);
    if (!phrase || !cand || phrase.length < 3) return 0;
    if (phrase === cand) return 1.0;

    const pToks = phrase.split(' ').filter((w) => w.length >= 2);
    const cToks = cand.split(' ').filter((w) => w.length >= 2);
    if (pToks.length < 2 || cToks.length < 2 || pToks.length > 10) return 0;

    const givenName = cToks[cToks.length - 1];
    const givenThresh = givenName.length <= 2 ? 1.0 : 0.80;

    let bestScore = 0;
    for (let start = 0; start < pToks.length; start++) {
      let pos = start;
      const matchedSims = [];
      let matchedNonPrint = 0;
      let givenSim = 0;

      for (let ci = 0; ci < cToks.length; ci++) {
        const ct = cToks[ci];
        const isGiven = (ci === cToks.length - 1);
        const isSurname = (ci === 0);
        // Từ <= 2 ký tự (Nở/no, An/an, Võ/vo...) phải khớp chính xác 1.0; họ <= 4 ký tự (Trần/tran) phải >= 0.85 (loại "tra" vs "tran" = 0.75!)
        const req = ct.length <= 2 ? 1.0 : (isSurname && ct.length <= 4 ? 0.85 : 0.78);

        let bestJ = -1, bestS = 0;
        const limitJ = Math.min(pToks.length, pos + 3);
        for (let j = pos; j < limitJ; j++) {
          const s = tokenSim(pToks[j], ct);
          if (s >= req && s > bestS) {
            bestS = s;
            bestJ = j;
          }
        }
        if (bestJ !== -1) {
          matchedSims.push(bestS);
          if (isGiven) givenSim = bestS;
          if (!PRINTED_OVERLAP_WORDS.has(ct)) matchedNonPrint++;
          pos = bestJ + 1;
        }
      }

      // Bắt buộc: khớp chặt tên gọi chính + khớp ít nhất 2 từ đúng thứ tự + ít nhất 1 từ đặc trưng không trùng chữ in sẵn
      if (givenSim >= givenThresh && matchedSims.length >= 2 && matchedNonPrint >= 1) {
        let sc = matchedSims.reduce((a, b) => a + b, 0) / cToks.length;
        if (matchedSims.length === cToks.length) sc = Math.min(1.0, sc + 0.05);
        if (sc > bestScore) bestScore = sc;
      }
    }
    return bestScore;
  }

  function buildRosterPool(state, activeClassId) {
    const pool = [];
    const classes = (state && Array.isArray(state.classes)) ? state.classes : [];
    const ordered = [
      ...classes.filter((c) => c.id === activeClassId),
      ...classes.filter((c) => c.id !== activeClassId)
    ];
    ordered.forEach((cl) => {
      (cl.students || []).forEach((s) => {
        pool.push({
          id: String(s.id || '').trim(),
          name: String(s.name || '').trim(),
          className: cl.name,
          classId: cl.id,
          isPrimaryClass: cl.id === activeClassId
        });
      });
    });
    return pool;
  }

  function matchStudentById(pool, rawId) {
    const clean = String(rawId || '').trim().toLowerCase().replace(/[^a-z0-9]/g, '');
    if (!clean || clean.length < 2) return null;
    const stripped = clean.replace(/^0+/, '');

    const exact = pool.find((p) => p.id.toLowerCase().replace(/[^a-z0-9]/g, '') === clean);
    if (exact) return Object.assign({ confidence: 1.0, matchedBy: 'SBD-Exact' }, exact);

    if (stripped.length >= 2) {
      const noZero = pool.filter((p) => p.id.toLowerCase().replace(/[^a-z0-9]/g, '').replace(/^0+/, '') === stripped);
      if (noZero.length === 1) return Object.assign({ confidence: 0.97, matchedBy: 'SBD-Trim0' }, noZero[0]);
    }

    // Khớp hậu tố 3-6 chữ số duy nhất trong lớp (VD: "001" -> "25TQTUDHOA001", "1001" -> "25TQTUDHOA1001")
    const digitsOnly = clean.replace(/\D/g, '');
    if (digitsOnly.length >= 3 && digitsOnly.length <= 6 && !/^(202[0-9])$/.test(digitsOnly)) {
      const primaryMatches = pool.filter((p) => p.isPrimaryClass && p.id.replace(/\D/g, '').endsWith(digitsOnly));
      if (primaryMatches.length === 1) return Object.assign({ confidence: 0.96, matchedBy: 'SBD-Suffix' }, primaryMatches[0]);
      const allMatches = pool.filter((p) => p.id.replace(/\D/g, '').endsWith(digitsOnly));
      if (allMatches.length === 1) return Object.assign({ confidence: 0.94, matchedBy: 'SBD-Suffix' }, allMatches[0]);
    }
    return null;
  }

  function matchStudentByName(state, activeClassId, rawName) {
    const pool = buildRosterPool(state, activeClassId);
    if (!pool.length || !rawName) return null;
    const clean = removeDiacritics(rawName);
    if (!clean || clean.length < 2) return null;

    const exact = pool.find((p) => removeDiacritics(p.name) === clean);
    if (exact) return Object.assign({ confidence: 1.0, matchedBy: 'Name-Exact' }, exact);

    const subPrimary = pool.filter((p) => p.isPrimaryClass && removeDiacritics(p.name).includes(clean));
    if (subPrimary.length === 1) return Object.assign({ confidence: 0.96, matchedBy: 'Name-Unique' }, subPrimary[0]);

    const scored = [];
    for (const entry of pool) {
      let sc = strictVietnameseNameScore(rawName, entry.name);
      if (sc > 0 && entry.isPrimaryClass) sc = Math.min(1.0, sc + 0.03);
      if (sc > 0) scored.push({ entry, sc });
    }
    scored.sort((a, b) => b.sc - a.sc);
    if (!scored.length) return null;
    const top1 = scored[0], top2 = scored[1] || { sc: 0 };
    if (top1.sc >= 0.74 && (top1.sc - top2.sc >= 0.06 || top1.sc >= 0.88)) {
      return Object.assign({ confidence: Math.round(top1.sc * 100) / 100, matchedBy: 'AI-Name' }, top1.entry);
    }
    return null;
  }

  function matchRosterBest(state, activeClassId, hints = {}) {
    const pool = buildRosterPool(state, activeClassId);
    if (!pool.length) return null;

    // Ưu tiên 1: Khớp Mã SV / SBD đọc trực tiếp từ phiếu (VD: 1010 -> 25TQTUDHOA1010, 1003 -> 25TQTUDHOA1003)
    if (hints.studentId) {
      const idHit = matchStudentById(pool, hints.studentId);
      if (idHit) {
        if (hints.studentName && isPlausibleVietnameseName(hints.studentName)) {
          const nameCheck = strictVietnameseNameScore(hints.studentName, idHit.name);
          if (nameCheck >= 0.45) return idHit;
        } else {
          return idHit;
        }
      }
    }

    // Ưu tiên 2: Nếu AI ánh xạ matchedId trong danh sách lớp -> kiểm chứng NHẤT QUÁN với raw studentId / studentName đọc từ phiếu!
    if (hints.matchedId) {
      const mHit = matchStudentById(pool, hints.matchedId);
      if (mHit) {
        const rawIdDigits = String(hints.studentId || '').replace(/\D/g, '');
        const hitDigits = String(mHit.id || '').replace(/\D/g, '');
        const idConsistent = !rawIdDigits || rawIdDigits.length < 3 || hitDigits.endsWith(rawIdDigits);
        const rawNameValid = hints.studentName && isPlausibleVietnameseName(hints.studentName);
        const nameConsistent = !rawNameValid || strictVietnameseNameScore(hints.studentName, mHit.name) >= 0.55;
        if (idConsistent && nameConsistent) {
          return Object.assign({}, mHit, { matchedBy: 'AI-ClosedSet' });
        }
      }
    }

    // Ưu tiên 3: Tìm mã số hợp lệ trong vùng cắt riêng chữ số SBD hoặc dòng SBD hoặc tên tệp
    const classNorm = String(hints.className || '').trim().toLowerCase().replace(/[^a-z0-9]/g, '');
    const srcForNums = String(hints.digitZoneText || '') + ' ' + String(hints.sbdLineText || '') + ' ' + String(hints.filename || '');
    const numMatches = srcForNums.match(/\b(?:[A-Za-z]{2,12}\d{3,6}|\d{3,8})\b/g) || [];
    for (const tok of numMatches) {
      const tLow = tok.toLowerCase();
      if (/^(202[0-9])$/.test(tLow)) continue;
      if (classNorm && tLow === classNorm) continue;
      const hit = matchStudentById(pool, tok);
      if (hit) return hit;
    }

    // Ưu tiên 4: Khớp Họ tên nghiêm ngặt CHỈ trên vùng Họ tên cô lập (TUYỆT ĐỐI KHÔNG quét trên toàn văn bản chữ in sẵn!)
    const nameSources = [
      hints.matchedName,
      hints.studentName,
      hints.nameLineText,
      hints.filename
    ].filter((s) => s && String(s).trim().length >= 3);
    if (!nameSources.length) return null;

    const scored = [];
    for (const entry of pool) {
      let bestForEntry = 0;
      for (const ns of nameSources) {
        let sc = strictVietnameseNameScore(ns, entry.name);
        if (sc > 0 && entry.isPrimaryClass) sc = Math.min(1.0, sc + 0.03);
        if (sc > bestForEntry) bestForEntry = sc;
      }
      if (bestForEntry > 0) scored.push({ entry, sc: bestForEntry });
    }
    scored.sort((a, b) => b.sc - a.sc);
    if (!scored.length) return null;

    const top1 = scored[0], top2 = scored[1] || { sc: 0 };
    if (top1.sc >= 0.85 && (top1.sc - top2.sc >= 0.10 || top1.sc >= 0.94)) {
      return Object.assign({ confidence: Math.round(top1.sc * 100) / 100, matchedBy: 'AI-NameToRosterId' }, top1.entry);
    }
    return null;
  }

  function getSuggestedUngradedStudents(state, exam, limit = 5) {
    if (!state || !exam) return [];
    const cl = (state.classes || []).find((c) => c.id === exam.classId) || (state.classes || [])[0];
    if (!cl || !Array.isArray(cl.students) || !cl.students.length) return [];
    const gradedIds = new Set((exam.results || []).map((r) => String(r.studentId || '').trim().toLowerCase()));
    const ungraded = cl.students.filter((s) => !gradedIds.has(String(s.id || '').trim().toLowerCase()));
    const list = ungraded.length ? ungraded : cl.students;
    return list.slice(0, limit).map((s) => ({ id: s.id, name: s.name, className: cl.name }));
  }

  function extractFromFilename(filename, state, activeClassId) {
    if (!filename) return null;
    const base = String(filename).replace(/\.[^.]+$/, '');
    if (/^(img|dsc|pxl|zalo|camera|scan|photo|screenshot|image)[_\-\s]*\d+/i.test(base)) return null;
    if (/^\d{10,}/.test(base)) return null;

    const cleanBase = base.replace(/[_\-]+/g, ' ');
    const matched = matchRosterBest(state, activeClassId, { filename: cleanBase });
    if (matched) {
      return {
        studentId: matched.id,
        studentName: matched.name,
        className: matched.className,
        examCode: '',
        source: 'filename-match',
        idAutoFilledFromRoster: false,
        confidence: matched.confidence
      };
    }
    return null;
  }

  function cropCanvasRegion(src, rx0, ry0, rx1, ry1, upscale = 1, pad = 0) {
    const x0 = Math.max(0, Math.floor(src.width * rx0));
    const y0 = Math.max(0, Math.floor(src.height * ry0));
    const x1 = Math.min(src.width, Math.ceil(src.width * rx1));
    const y1 = Math.min(src.height, Math.ceil(src.height * ry1));
    const w = Math.max(20, x1 - x0), h = Math.max(20, y1 - y0);
    const dw = Math.round(w * upscale), dh = Math.round(h * upscale);
    const out = document.createElement('canvas');
    out.width = dw + pad * 2;
    out.height = dh + pad * 2;
    const ctx = out.getContext('2d', { willReadFrequently: true });
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, out.width, out.height);
    ctx.drawImage(src, x0, y0, w, h, pad, pad, dw, dh);
    return out;
  }

  function extractColorStripGeometry(sourceCanvas, corners) {
    const sW = sourceCanvas.width, sH = sourceCanvas.height;
    let tiltRad = 0;
    let topMarkerY = Math.round(sH * 0.14);
    let leftX = 0, rightX = sW;

    if (corners && corners.length === 4) {
      tiltRad = Math.atan2(corners[1].y - corners[0].y, corners[1].x - corners[0].x);
      const cx = sW / 2, cy = sH / 2;
      const cosA = Math.cos(-tiltRad), sinA = Math.sin(-tiltRad);
      const rotPt = (p) => ({
        x: cx + (p.x - cx) * cosA - (p.y - cy) * sinA,
        y: cy + (p.x - cx) * sinA + (p.y - cy) * cosA
      });
      const rTL = rotPt(corners[0]), rTR = rotPt(corners[1]);
      topMarkerY = Math.min(rTL.y, rTR.y);
      const spanX = Math.max(200, Math.abs(rTR.x - rTL.x));
      const midX = (rTL.x + rTR.x) / 2;
      leftX = Math.max(0, Math.round(midX - spanX * 0.55));
      rightX = Math.min(sW, Math.round(midX + spanX * 0.55));
    }

    const deskewed = document.createElement('canvas');
    deskewed.width = sW; deskewed.height = sH;
    const dctx = deskewed.getContext('2d', { willReadFrequently: true });
    dctx.fillStyle = '#ffffff';
    dctx.fillRect(0, 0, sW, sH);
    dctx.save();
    dctx.translate(sW / 2, sH / 2);
    if (Math.abs(tiltRad) > 0.006 && Math.abs(tiltRad) < 0.7) dctx.rotate(-tiltRad);
    dctx.drawImage(sourceCanvas, -sW / 2, -sH / 2);
    dctx.restore();

    const hasAboveCornerHeader = topMarkerY >= sH * 0.08;
    const cropY0 = 0;
    const cropY1 = hasAboveCornerHeader
      ? Math.min(sH, Math.max(Math.round(topMarkerY * 1.06), Math.round(sH * 0.15)))
      : Math.min(sH, Math.round(sH * 0.30));

    const cropW = Math.max(220, rightX - leftX);
    const cropH = Math.max(80, cropY1 - cropY0);

    // 1. Bản màu xử lý OCR nội bộ (tối đa 1500px)
    const sc = Math.min(1.9, Math.max(1.15, 1500 / cropW));
    const colorStripCanvas = document.createElement('canvas');
    colorStripCanvas.width = Math.round(cropW * sc);
    colorStripCanvas.height = Math.round(cropH * sc);
    const cctx = colorStripCanvas.getContext('2d', { willReadFrequently: true });
    cctx.fillStyle = '#ffffff';
    cctx.fillRect(0, 0, colorStripCanvas.width, colorStripCanvas.height);
    cctx.drawImage(deskewed, leftX, cropY0, cropW, cropH, 0, 0, colorStripCanvas.width, colorStripCanvas.height);

    // 2. Bản màu SẮC NÉT gọn nhẹ (<= 1280px, JPEG 0.85, ~55-75 KB) để Gemini Vision đọc chính xác tuyệt đối dấu tiếng Việt & chữ số!
    const aiW = Math.min(1280, colorStripCanvas.width);
    const aiH = Math.round((colorStripCanvas.height * aiW) / colorStripCanvas.width);
    const aiC = document.createElement('canvas');
    aiC.width = aiW; aiC.height = aiH;
    aiC.getContext('2d').drawImage(colorStripCanvas, 0, 0, aiW, aiH);
    const compactAiJpegDataUrl = aiC.toDataURL('image/jpeg', 0.85);

    // 3. Ảnh xem trước thu gọn cho giao diện Kết quả
    const pvW = Math.min(720, colorStripCanvas.width);
    const pvH = Math.round((colorStripCanvas.height * pvW) / colorStripCanvas.width);
    const pvC = document.createElement('canvas');
    pvC.width = pvW; pvC.height = pvH;
    pvC.getContext('2d').drawImage(colorStripCanvas, 0, 0, pvW, pvH);
    const headerPreviewDataUrl = pvC.toDataURL('image/jpeg', 0.80);

    // Giải phóng canvas tạm ngay để tiết kiệm RAM di động
    deskewed.width = 0; deskewed.height = 0;
    aiC.width = 0; aiC.height = 0;
    pvC.width = 0; pvC.height = 0;

    return { colorStripCanvas, compactAiJpegDataUrl, headerPreviewDataUrl, hasAboveCornerHeader };
  }

  // Phiên bản nhanh đồng bộ (dùng để hiện ngay dải ảnh đầu phiếu lên UI)
  function prepareTopHeaderCanvases(sourceCanvas, corners) {
    const base = extractColorStripGeometry(sourceCanvas, corners);
    return {
      colorStripCanvas: base.colorStripCanvas,
      compactAiJpegDataUrl: base.compactAiJpegDataUrl,
      headerPreviewDataUrl: base.headerPreviewDataUrl,
      hasAboveCornerHeader: base.hasAboveCornerHeader
    };
  }

  // Phiên bản ĐA LUỒNG SONG SONG (đẩy toàn bộ vòng lặp tách mực & làm dày nét ra Web Worker ngoài luồng UI!)
  async function prepareTopHeaderCanvasesAsync(sourceCanvas, corners) {
    const base = extractColorStripGeometry(sourceCanvas, corners);
    const { colorStripCanvas, hasAboveCornerHeader } = base;
    const cw = colorStripCanvas.width, ch = colorStripCanvas.height;
    const srcImg = colorStripCanvas.getContext('2d', { willReadFrequently: true }).getImageData(0, 0, cw, ch);

    let pxRes = null;
    if (window.HKNWorkerPool && window.HKNWorkerPool.processHeaderPixelsAsync) {
      pxRes = await window.HKNWorkerPool.processHeaderPixelsAsync(srcImg.data, cw, ch);
    } else {
      // Fallback tối giản
      pxRes = { grayData: srcImg.data, penData: srcImg.data, hasColoredPenInk: false };
    }

    const ocrGrayCanvas = document.createElement('canvas');
    ocrGrayCanvas.width = cw; ocrGrayCanvas.height = ch;
    const gctx = ocrGrayCanvas.getContext('2d', { willReadFrequently: true });
    const gImg = gctx.createImageData(cw, ch);
    gImg.data.set(pxRes.grayData);
    gctx.putImageData(gImg, 0, 0);

    const penInkCanvas = document.createElement('canvas');
    penInkCanvas.width = cw; penInkCanvas.height = ch;
    const pctx = penInkCanvas.getContext('2d', { willReadFrequently: true });
    const pImg = pctx.createImageData(cw, ch);
    pImg.data.set(pxRes.penData);
    pctx.putImageData(pImg, 0, 0);

    // Xóa các dấu chấm nhỏ in sẵn (dòng chấm "...........") trên vùng cắt để Tesseract đọc số viết tay 1001/1003 sạch tuyệt đối!
    function removeTinyPrinterDots(canvasEl) {
      if (!canvasEl || !canvasEl.width || !canvasEl.height) return canvasEl;
      const w = canvasEl.width, h = canvasEl.height;
      const ctx = canvasEl.getContext('2d', { willReadFrequently: true });
      const img = ctx.getImageData(0, 0, w, h);
      const d = img.data;
      const bin = new Uint8Array(w * h);
      for (let i = 0, p = 0; p < w * h; p++, i += 4) bin[p] = d[i] < 175 ? 1 : 0;

      const vis = new Uint8Array(w * h);
      const q = new Int32Array(w * h);
      const comp = new Int32Array(32);
      for (let y = 1; y < h - 1; y++) {
        for (let x = 1; x < w - 1; x++) {
          const start = y * w + x;
          if (!bin[start] || vis[start]) continue;
          let qh = 0, qt = 0, cnt = 0;
          q[qt++] = start; vis[start] = 1;
          while (qh < qt) {
            const cur = q[qh++];
            if (cnt < 32) comp[cnt] = cur;
            cnt++;
            const cy = Math.floor(cur / w), cx = cur - cy * w;
            if (cx > 0 && bin[cur - 1] && !vis[cur - 1]) { vis[cur - 1] = 1; q[qt++] = cur - 1; }
            if (cx + 1 < w && bin[cur + 1] && !vis[cur + 1]) { vis[cur + 1] = 1; q[qt++] = cur + 1; }
            if (cy > 0 && bin[cur - w] && !vis[cur - w]) { vis[cur - w] = 1; q[qt++] = cur - w; }
            if (cy + 1 < h && bin[cur + w] && !vis[cur + w]) { vis[cur + w] = 1; q[qt++] = cur + w; }
          }
          // Xóa các chấm in li ti (diện tích <= 14px ở phóng đại 2x) để lại nguyên nét chữ viết tay liên mạch
          if (cnt <= 14) {
            for (let k = 0; k < cnt; k++) {
              const di = comp[k] * 4;
              d[di] = d[di + 1] = d[di + 2] = 255;
            }
          }
        }
      }
      ctx.putImageData(img, 0, 0);
      return canvasEl;
    }

    // Tự định tâm hàng viết tay (yBand) dựa trên mật độ mực bút bi trong vùng Họ tên (x: 18%..54%, y: 24%..64%)
    // Giúp cắt ĐÚNG hàng "Họ và tên ... Số báo danh: 1010", loại bỏ hẳn tiêu đề "GIẤY LÀM BÀI KIỂM TRA" phía trên!
    let rowY0 = 0.28, rowY1 = 0.62;
    if (hasAboveCornerHeader && pxRes.hasColoredPenInk) {
      const pdArr = pxRes.penData;
      const xStart = Math.floor(cw * 0.18), xEnd = Math.ceil(cw * 0.54);
      const yMin = Math.floor(ch * 0.24), yMax = Math.ceil(ch * 0.64);
      let wSum = 0, yWeighted = 0;
      for (let y = yMin; y < yMax; y += 2) {
        const rOff = y * cw;
        let rowInk = 0;
        for (let x = xStart; x < xEnd; x += 2) {
          if (pdArr[(rOff + x) * 4] < 210) rowInk++;
        }
        if (rowInk > 0) { wSum += rowInk; yWeighted += rowInk * (y / ch); }
      }
      if (wSum >= 12) {
        const centerY = yWeighted / wSum;
        rowY0 = Math.max(0.24, Math.min(0.42, centerY - 0.13));
        rowY1 = Math.min(0.66, Math.max(0.50, centerY + 0.14));
      }
    }

    const baseForZones = pxRes.hasColoredPenInk ? penInkCanvas : ocrGrayCanvas;
    // Vùng Họ và tên: [0.17 .. 0.56] — căn đúng hàng viết tay, loại trừ "GIẤY LÀM BÀI KIỂM TRA" và "Giám thị 1"
    const nameZoneCanvas = hasAboveCornerHeader
      ? removeTinyPrinterDots(cropCanvasRegion(baseForZones, 0.17, rowY0, 0.56, rowY1, 1.4, 12))
      : removeTinyPrinterDots(cropCanvasRegion(baseForZones, 0.22, 0.34, 0.66, 0.85, 1.25, 10));

    // Vùng Số báo danh tách 2 cửa sổ sạch tránh dính "Lớp: 25TQTUDHOA01" ở bên phải:
    //   - sbdInnerZoneCanvas [0.60 .. 0.74]: khớp chuẩn phiếu chuẩn (1003, 1001)
    //   - sbdZoneCanvas      [0.64 .. 0.78]: khớp chuẩn phiếu hơi lệch phải (1010)
    //   - sbdGrayZoneCanvas  [0.61 .. 0.76]: bản xám xóa chấm cho bút mực đen/xanh đen
    const sbdInnerZoneCanvas = hasAboveCornerHeader
      ? removeTinyPrinterDots(cropCanvasRegion(baseForZones, 0.60, rowY0, 0.74, rowY1, 2.4, 16))
      : null;
    const sbdZoneCanvas = hasAboveCornerHeader
      ? removeTinyPrinterDots(cropCanvasRegion(baseForZones, 0.64, rowY0, 0.78, rowY1, 2.4, 16))
      : null;
    const sbdGrayZoneCanvas = hasAboveCornerHeader
      ? removeTinyPrinterDots(cropCanvasRegion(ocrGrayCanvas, 0.61, rowY0, 0.76, rowY1, 2.4, 16))
      : null;

    return {
      colorStripCanvas,
      compactAiJpegDataUrl: base.compactAiJpegDataUrl,
      headerPreviewDataUrl: base.headerPreviewDataUrl,
      ocrGrayCanvas,
      penInkCanvas,
      nameZoneCanvas,
      sbdInnerZoneCanvas,
      sbdZoneCanvas,
      sbdGrayZoneCanvas,
      hasColoredPenInk: pxRes.hasColoredPenInk,
      hasAboveCornerHeader
    };
  }

  function cleanHandwrittenName(raw) {
    let s = String(raw || '')
      .replace(/[|_~`^=+*<>[\]{}\\]/g, ' ')
      .replace(/[._\-]{2,}/g, ' ')
      .replace(/\b(họ\s*và\s*tên|họ\s*tên|thí\s*sinh|số\s*báo\s*danh|sbd|lớp|giám\s*thị|giấy\s*làm\s*bài|kiểm\s*tra)\b/gi, ' ')
      .replace(/\d+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    s = s.replace(/^[^\p{L}]+|[^\p{L}]+$/gu, '').trim();
    return s;
  }

  function cleanHandwrittenSbd(raw, digitBias = false) {
    let s = String(raw || '').trim().replace(/[._\-\s:,;]+/g, '');
    if (!s) return '';
    if (digitBias && s.length >= 3 && s.length <= 10) {
      const digitCnt = (s.match(/\d/g) || []).length;
      if (digitCnt >= 2) {
        s = s.replace(/[lI|!]/g, '1').replace(/[OoQD]/g, '0').replace(/[Zz]/g, '2').replace(/[Ss]/g, '5').replace(/[Bb]/g, '8');
      }
    }
    const m = s.match(/([A-Za-z]{0,12}\d{3,10}|\d{3,10})/);
    if (!m) return '';
    const val = m[1];
    if (/^(202[0-9])$/.test(val)) return '';
    return val;
  }

  function parseVietnameseHeaderFields(rawGrayText, penInkText = '', zoneNameText = '', zoneSbdText = '', digitZoneText = '') {
    const text = String(rawGrayText || '').replace(/\r\n/g, '\n');
    const out = {
      studentId: '',
      studentName: '',
      className: '',
      examCode: '',
      nameLineText: '',
      sbdLineText: '',
      digitZoneText: String(digitZoneText || '').trim(),
      cleanedTopStripText: stripBoilerplate(zoneNameText + ' ' + penInkText + ' ' + text)
    };

    // Ưu tiên 1: Số báo danh đọc từ lượt CHỈ CHỮ SỐ (0-9) siêu sạch trên vùng phóng đại 2x!
    const dOnly = cleanHandwrittenSbd(digitZoneText, true);
    const zSbd = cleanHandwrittenSbd(zoneSbdText, true);
    if (dOnly && /^\d{3,8}$/.test(dOnly)) {
      out.studentId = dOnly;
      out.sbdLineText = dOnly;
    } else if (zSbd) {
      out.studentId = zSbd;
      out.sbdLineText = zSbd;
    } else {
      const mSbdBetween = text.match(/(?:số\s*báo\s*danh|so\s*bao\s*danh|sbd|mã\s*(?:sv|hv|hs|sinh\s*viên|học\s*viên))\s*[:.\-#]*\s*([A-Za-z0-9._\-\s]{0,22}?)(?=\b(?:lớp|lop|class|mã\s*đề|giám\s*thị)\b|\n|$)/i);
      if (mSbdBetween) {
        const val = cleanHandwrittenSbd(mSbdBetween[1]);
        if (val) out.studentId = val;
      }
    }

    // 2. Đọc Họ và tên từ vùng tên + dòng có nhãn
    const zName = cleanHandwrittenName(zoneNameText);
    if (zName.length >= 4) {
      out.studentName = zName;
      out.nameLineText = zName;
    }

    const lines = text.split('\n').map((l) => l.trim()).filter(Boolean);
    for (const line of lines) {
      if (/(?:họ\s*(?:và|&)?\s*tên|ho\s*(?:va)?\s*ten)/i.test(line)) out.nameLineText += ' ' + line;
      if (/(?:số\s*báo\s*danh|so\s*bao\s*danh|sbd|mã\s*(?:sv|hv|hs|phách))/i.test(line)) out.sbdLineText += ' ' + line;
    }
    if (!out.studentName) {
      const mName = text.match(/(?:họ\s*(?:và|&)?\s*tên(?:\s*thí\s*sinh|\s*học\s*(?:sinh|viên))?)\s*[:.\-]*\s*([^\n\r0-9]{3,52})/i);
      if (mName) {
        const cleaned = cleanHandwrittenName(mName[1].replace(/\b(ngày\s*sinh|số\s*báo|sbd|lớp|lop|phòng|giám\s*thị)\b.*$/i, ''));
        if (cleaned.length >= 4) out.studentName = cleaned;
      }
    }

    // 3. Đọc Lớp & Mã đề viết tay
    const mClass = (text + '\n' + penInkText).match(/(?:lớp|lop|class)\s*[:.\-]*\s*([A-Za-z0-9À-ỹ\-_\/]{2,22})/i);
    if (mClass) {
      const c = mClass[1].replace(/[._]{2,}.*$/, '').trim();
      if (c.length >= 2) out.className = c;
    } else if (penInkText) {
      const mCodeCls = penInkText.match(/\b(\d{2}[A-Z]{3,10}\d{2})\b/);
      if (mCodeCls) out.className = mCodeCls[1];
    }

    const mCode = (text + '\n' + penInkText).match(/(?:mã\s*đề(?:\s*thi)?|mđ)\s*[:.\-#\n\s]*(\d{3,4})/i);
    if (mCode) out.examCode = mCode[1].trim();
    else if (penInkText) {
      const mHandCode = penInkText.match(/\b(000\d|00[1-9]\d)\b/);
      if (mHandCode) out.examCode = mHandCode[1];
    }

    return out;
  }

  // Hỗ trợ đa chuẩn khóa AI Vision miễn phí: Google Gemini ("AIza...", "AQ....") & Groq ("gsk_...")
  // Tự động dò mô hình Free-tier đang có hạn mức sống qua ListModels (ưu tiên bản ổn định, loại mô hình preview quota = 0!)
  const cachedKeyRoute = new Map();
  const cachedKeyModels = new Map();

  function isGroqKey(rawKey) {
    const key = String(rawKey || '').trim();
    return key.startsWith('gsk_') && key.length >= 24 && !/\s/.test(key);
  }

  function isValidGeminiKeyFormat(rawKey) {
    const key = String(rawKey || '').trim();
    if (!key || /\s/.test(key) || key.length < 24) return false;
    return key.startsWith('AIza') || key.startsWith('AQ.') || key.startsWith('gsk_');
  }

  function rankDiscoveredModel(modelId) {
    const id = String(modelId || '').toLowerCase();
    // Loại triệt để các mô hình sinh ảnh/âm thanh/nhúng/thử nghiệm đặc thù vốn có hạn mức Free tier = 0 (gây lỗi 429 giả!)
    if (/(embedding|aqa|imagen|veo|tts|audio|live|native|robotics|computer-use|deep-research|learnlm|lyria|chirp|image|thinking|bisociat|customtools)/.test(id)) {
      return -1;
    }
    const isGemini = id.includes('gemini');
    const isGemma3 = /^gemma-3-(27b|12b|4b)-it/.test(id);
    if (!isGemini && !isGemma3) return -1;

    // Ưu tiên hàng đầu các mô hình ổn định có hạn mức Free tier cao nhất
    if (id === 'gemini-2.5-flash-lite') return 120;
    if (id === 'gemini-2.5-flash') return 115;
    if (id === 'gemini-flash-lite-latest') return 112;
    if (id === 'gemini-flash-latest') return 108;
    if (id === 'gemini-2.0-flash-lite') return 104;
    if (id === 'gemini-2.0-flash') return 100;
    if (id === 'gemini-3-flash' || id === 'gemini-3-flash-preview') return 95;
    if (id === 'gemma-3-27b-it') return 88;
    if (id === 'gemma-3-12b-it') return 84;
    if (id === 'gemma-3-4b-it') return 78;

    let score = 20;
    if (id.includes('flash')) score += 45;
    else if (id.includes('pro')) score += 12;
    if (id.includes('lite')) score += 6;
    if (id.includes('gemini-2.5')) score += 22;
    else if (id.includes('gemini-3')) score += 18;
    else if (id.includes('gemini-2.0')) score += 14;
    if (id.includes('preview') || id.includes('exp')) score -= 18;
    if (id.includes('001') || id.includes('002')) score -= 2;
    return score;
  }

  async function discoverModelsForKey(key) {
    if (isGroqKey(key)) return ['meta-llama/llama-4-scout-17b-16e-instruct', 'meta-llama/llama-4-maverick-17b-128e-instruct'];
    if (cachedKeyModels.has(key)) return cachedKeyModels.get(key);
    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timer = controller ? setTimeout(() => controller.abort(), 9000) : null;
    try {
      const url = `https://generativelanguage.googleapis.com/v1beta/models?key=${encodeURIComponent(key)}`;
      const opts = { method: 'GET' };
      if (controller) opts.signal = controller.signal;
      const res = await fetch(url, opts);
      if (timer) clearTimeout(timer);
      if (!res.ok) return null;
      const json = await res.json();
      const rawModels = Array.isArray(json && json.models) ? json.models : [];
      const ranked = rawModels
        .filter((m) => Array.isArray(m.supportedGenerationMethods) && m.supportedGenerationMethods.includes('generateContent'))
        .map((m) => String(m.name || '').replace(/^models\//, '').trim())
        .map((id) => ({ id, score: rankDiscoveredModel(id) }))
        .filter((x) => x.score > 0)
        .sort((a, b) => b.score - a.score)
        .map((x) => x.id);

      const unique = [...new Set(ranked)].slice(0, 12);
      if (unique.length) {
        cachedKeyModels.set(key, unique);
        return unique;
      }
      return null;
    } catch (_) {
      if (timer) clearTimeout(timer);
      return null;
    }
  }

  function buildCandidateEndpoints(key) {
    if (isGroqKey(key)) {
      return [{
        name: 'Groq Vision',
        isOpenAiCompat: true,
        buildUrl: () => 'https://api.groq.com/openai/v1/chat/completions',
        headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${key}` }
      }];
    }
    const genEndpoint = {
      name: 'Gemini API',
      buildUrl: (mdl) => `https://generativelanguage.googleapis.com/v1beta/models/${mdl}:generateContent?key=${encodeURIComponent(key)}`,
      headers: { 'Content-Type': 'application/json' }
    };
    const vertexEndpoint = {
      name: 'Vertex Express',
      buildUrl: (mdl) => `https://aiplatform.googleapis.com/v1/publishers/google/models/${mdl}:generateContent?key=${encodeURIComponent(key)}`,
      headers: { 'Content-Type': 'application/json' }
    };
    const ordered = [genEndpoint, vertexEndpoint];
    const cached = cachedKeyRoute.get(key);
    if (cached && cached.endpointName) {
      ordered.sort((a, b) => (a.name === cached.endpointName ? -1 : b.name === cached.endpointName ? 1 : 0));
    }
    return ordered;
  }

  async function getOrderedModelsForKey(key) {
    const discovered = await discoverModelsForKey(key);
    const fallbackBase = [
      'gemini-2.5-flash-lite', 'gemini-2.5-flash', 'gemini-flash-lite-latest',
      'gemini-flash-latest', 'gemini-2.0-flash-lite', 'gemini-2.0-flash',
      'gemini-3-flash-preview', 'gemma-3-27b-it', 'gemma-3-12b-it'
    ];
    const base = (discovered && discovered.length) ? discovered : fallbackBase;
    const cached = cachedKeyRoute.get(key);
    if (cached && cached.model && base.includes(cached.model)) {
      return [cached.model, ...base.filter((m) => m !== cached.model)];
    }
    return base;
  }

  function parseAiJsonResponseText(txt) {
    const jsonMatch = String(txt || '').match(/\{[\s\S]*\}/);
    if (!jsonMatch) return null;
    const obj = JSON.parse(jsonMatch[0]);
    const rawName = cleanHandwrittenName(obj.raw_name || obj.studentName || '');
    const rawId = String(obj.raw_id || obj.studentId || '').trim();
    const matchedId = String(obj.matched_id || '').trim();
    const matchedName = String(obj.matched_name || '').trim();
    const clsName = String(obj.class_name || obj.className || '').trim();
    return {
      studentId: rawId,
      studentName: rawName,
      matchedId,
      matchedName,
      className: clsName,
      examCode: String(obj.exam_code || obj.examCode || '').replace(/\D/g, '').trim(),
      confidence: Number(obj.confidence) || 0.90,
      matchBasis: String(obj.match_basis || 'none'),
      nameLineText: matchedName || rawName,
      sbdLineText: matchedId || rawId,
      digitZoneText: rawId,
      cleanedTopStripText: stripBoilerplate(matchedName || rawName),
      rawText: txt,
      source: 'gemini-vision'
    };
  }

  // ĐỌC TRỰC TIẾP TỪ ẢNH GỐC BẰNG AI VISION (TỰ ĐỘNG CHỌN MÔ HÌNH FREE-TIER SỐNG: GEMINI / GEMMA 3 / GROQ VISION)
  async function runGeminiVisionHeader(compactJpegDataUrl, apiKey, rosterLines, sheetMode) {
    const key = String(apiKey || '').trim();
    const b64 = String(compactJpegDataUrl || '').split(',')[1];
    if (!b64 || !key) return null;

    const modeNote = sheetMode === 'cut'
      ? 'Phiếu chế độ Cắt phách: đọc chính xác Mã phách (raw_id) và Mã đề (exam_code).'
      : 'NHIỆM VỤ: Đọc TRỰC TIẾP và CHÍNH XÁC nét chữ học sinh viết tay trên tờ phiếu ảnh gốc này tại 4 mục: ' +
        '(1) "Họ và tên thí sinh:" -> raw_name (ghi đúng họ tên có dấu tiếng Việt học sinh đã viết trên phiếu, VD: "Võ Phạm Anh Thư", "Bùi Huy Hoàng", "Trần Phạm Minh Tuấn"); ' +
        '(2) "Số báo danh:" (nằm giữa chữ "Số báo danh" và chữ "Lớp", VD: "1001", "1003", "1010", "001") -> raw_id (nếu học sinh để trống không viết gì thì trả về "", TUYỆT ĐỐI KHÔNG lấy mã lớp như "25TQTUDHOA01" ở mục "Lớp:" điền sang raw_id!); ' +
        '(3) "Lớp:" -> class_name; ' +
        '(4) ô "Mã đề thi" viết tay -> exam_code.';

    const rosterBlock = rosterLines
      ? `\nDANH SÁCH LỚP THAM CHIẾU (Mã SV | Họ và tên):\n${rosterLines}\nQUY TẮC ĐỐI CHIẾU: Sau khi đọc đúng raw_name và raw_id từ ảnh gốc, nếu raw_id (đủ hoặc 3-5 số cuối duy nhất) HOẶC raw_name khớp chính xác với ĐÚNG 1 học viên trong danh sách trên, điền matched_id và matched_name của học viên đó. Nếu không chắc chắn khớp ai trong danh sách thì để matched_id="" và matched_name="", chỉ giữ đúng raw_name và raw_id đọc được từ ảnh gốc!`
      : '';

    const prompt =
      `Bạn là chuyên gia khảo thí 20 năm kinh nghiệm đọc chữ viết tay tiếng Việt trên bài kiểm tra. ${modeNote}${rosterBlock}\n` +
      'Trả về DUY NHẤT 1 đối tượng JSON hợp lệ (không markdown, không giải thích): ' +
      '{"raw_name":"","raw_id":"","matched_id":"","matched_name":"","class_name":"","exam_code":"","confidence":0.0,"match_basis":"id|name|both|none"}';

    const models = await getOrderedModelsForKey(key);
    const endpoints = buildCandidateEndpoints(key);

    // Kênh Groq Vision (miễn phí, tương thích OpenAI Vision)
    if (endpoints[0] && endpoints[0].isOpenAiCompat) {
      const ep = endpoints[0];
      let lastStatus = 0;
      for (const mdl of models) {
        const body = JSON.stringify({
          model: mdl,
          temperature: 0.02,
          max_tokens: 300,
          messages: [{
            role: 'user',
            content: [
              { type: 'text', text: prompt },
              { type: 'image_url', image_url: { url: compactJpegDataUrl } }
            ]
          }]
        });
        const res = await fetch(ep.buildUrl(mdl), { method: 'POST', headers: ep.headers, body });
        if (res.ok) {
          const data = await res.json();
          cachedKeyRoute.set(key, { endpointName: ep.name, model: mdl });
          const txt = (data.choices && data.choices[0] && data.choices[0].message && data.choices[0].message.content) || '';
          return parseAiJsonResponseText(txt);
        }
        lastStatus = res.status;
        if (res.status === 401 || res.status === 403) break;
      }
      throw new Error('Groq Vision API trả về lỗi ' + (lastStatus || 'mạng'));
    }

    const makePayload = (strictJsonMode) => {
      const genCfg = { temperature: 0.02 };
      if (strictJsonMode) genCfg.responseMimeType = 'application/json';
      return JSON.stringify({
        contents: [{
          role: 'user',
          parts: [
            { text: prompt },
            { inlineData: { mimeType: 'image/jpeg', data: b64 } }
          ]
        }],
        generationConfig: genCfg
      });
    };

    let data = null, lastStatus = 0;
    for (const ep of endpoints) {
      for (const mdl of models) {
        const isGemma = mdl.toLowerCase().startsWith('gemma');
        // Vertex Express không chạy gemma mở trực tiếp bằng đường dẫn google publisher
        if (ep.name === 'Vertex Express' && isGemma) continue;
        for (let attempt = 0; attempt < 2; attempt++) {
          const url = ep.buildUrl(mdl);
          const strictJson = !isGemma && attempt === 0;
          const res = await fetch(url, { method: 'POST', headers: ep.headers, body: makePayload(strictJson) });
          if (res.ok) {
            data = await res.json();
            cachedKeyRoute.set(key, { endpointName: ep.name, model: mdl });
            break;
          }
          lastStatus = res.status;
          if (res.status === 400 && strictJson) continue;
          if (res.status === 429) break; // Chuyển ngay sang mô hình tiếp theo có hạn mức Free-tier thay vì chờ!
          if (res.status === 401 || res.status === 403) break;
          break;
        }
        if (data || lastStatus === 401 || lastStatus === 403) break;
      }
      if (data) break;
    }
    if (!data) throw new Error('Gemini API trả về lỗi ' + (lastStatus || 'mạng'));

    const parts = (data.candidates && data.candidates[0] && data.candidates[0].content && data.candidates[0].content.parts) || [];
    const txt = parts.filter((p) => !p.thought).map((p) => p.text || '').join('\n').trim() || parts.map((p) => p.text || '').join('\n').trim();
    return parseAiJsonResponseText(txt);
  }

  // CHẾ ĐỘ DỰ PHÒNG OFFLINE (TESSERACT): CHỜ THƯ VIỆN TẢI + TỰ HỒI PHỤC WORKER + ĐỌC 3 CỬA SỔ SBD SẠCH!
  async function waitForTesseract(maxMs = 2500) {
    const start = Date.now();
    while (typeof window.Tesseract === 'undefined' && (Date.now() - start) < maxMs) {
      await new Promise((r) => setTimeout(r, 120));
    }
    return typeof window.Tesseract !== 'undefined';
  }

  async function runTesseractHeader(prep, onStatus) {
    const ready = await waitForTesseract(2500);
    if (!ready) {
      throw new Error('Thư viện OCR (Tesseract.js) chưa tải xong.');
    }
    if (onStatus) onStatus('🧠 Đang quét chữ số SBD & tách mực bút bi từ phiếu gốc...');

    let digitZoneText = '', zoneNameText = '', zoneSbdText = '', penInkText = '', rawGrayText = '';

    // 1. Lượt chuyên biệt CHỈ CHỮ SỐ 0-9 trên 3 cửa sổ cắt SBD sạch (không dính mã lớp bên phải!)
    const sbdTargets = [prep.sbdInnerZoneCanvas, prep.sbdGrayZoneCanvas, prep.sbdZoneCanvas].filter(Boolean);
    if (sbdTargets.length) {
      try {
        if (!tessDigitWorkerPromise) {
          tessDigitWorkerPromise = window.Tesseract.createWorker('eng')
            .then(async (w) => {
              if (w.setParameters) {
                await w.setParameters({ tessedit_char_whitelist: '0123456789', tessedit_pageseg_mode: '7' });
              }
              return w;
            })
            .catch((err) => { tessDigitWorkerPromise = null; throw err; });
        }
        const dw = await tessDigitWorkerPromise;
        const digitHits = [];
        for (const tgt of sbdTargets) {
          try {
            if (dw.setParameters) await dw.setParameters({ tessedit_char_whitelist: '0123456789', tessedit_pageseg_mode: '7' });
            const rd = await dw.recognize(tgt);
            let t = (rd && rd.data && rd.data.text) ? rd.data.text.replace(/\D+/g, ' ').trim() : '';
            if (!t && dw.setParameters) {
              await dw.setParameters({ tessedit_char_whitelist: '0123456789', tessedit_pageseg_mode: '6' });
              const rd2 = await dw.recognize(tgt);
              t = (rd2 && rd2.data && rd2.data.text) ? rd2.data.text.replace(/\D+/g, ' ').trim() : '';
            }
            if (t) digitHits.push(t);
          } catch (_) {}
        }
        digitZoneText = digitHits.join(' ').trim();
      } catch (_) {
        tessDigitWorkerPromise = null;
      }
    }

    // 2. Lượt đọc tiếng Việt trên vùng Họ và tên + dải đầu phiếu
    try {
      if (!tessWorkerPromise) {
        tessWorkerPromise = window.Tesseract.createWorker('vie+eng')
          .catch(() => window.Tesseract.createWorker('eng'))
          .catch((err) => { tessWorkerPromise = null; throw err; });
      }
      const worker = await tessWorkerPromise;

      if (prep.nameZoneCanvas) {
        try {
          const rn = await worker.recognize(prep.nameZoneCanvas);
          zoneNameText = (rn && rn.data && rn.data.text) ? rn.data.text : '';
        } catch (_) {}
      }
      if (!digitZoneText && prep.sbdInnerZoneCanvas) {
        try {
          const rs = await worker.recognize(prep.sbdInnerZoneCanvas);
          zoneSbdText = (rs && rs.data && rs.data.text) ? rs.data.text : '';
        } catch (_) {}
      }
      if (prep.hasColoredPenInk && prep.penInkCanvas) {
        try {
          const rp = await worker.recognize(prep.penInkCanvas);
          penInkText = (rp && rp.data && rp.data.text) ? rp.data.text : '';
        } catch (_) {}
      }
      if (prep.ocrGrayCanvas) {
        try {
          const rg = await worker.recognize(prep.ocrGrayCanvas);
          rawGrayText = (rg && rg.data && rg.data.text) ? rg.data.text : '';
        } catch (_) {}
      }
    } catch (_) {
      tessWorkerPromise = null;
    }

    const parsed = parseVietnameseHeaderFields(rawGrayText, penInkText, zoneNameText, zoneSbdText, digitZoneText);
    return Object.assign(parsed, {
      rawText: `[DIGITS] ${digitZoneText}\n[ZONE_NAME] ${zoneNameText}\n[PEN] ${penInkText}\n[GRAY] ${rawGrayText}`,
      source: digitZoneText ? 'tesseract-digits+ink' : (prep.hasColoredPenInk ? 'tesseract-ink-copy' : 'tesseract-ocr')
    });
  }

  function releasePrepCanvases(prep) {
    if (!prep) return;
    ['colorStripCanvas', 'ocrGrayCanvas', 'penInkCanvas', 'nameZoneCanvas', 'sbdInnerZoneCanvas', 'sbdZoneCanvas', 'sbdGrayZoneCanvas'].forEach((k) => {
      if (prep[k]) { prep[k].width = 0; prep[k].height = 0; prep[k] = null; }
    });
  }

  async function scanHeaderInfoWithAI(opts) {
    const { sourceCanvas, corners, state, activeClassId, filename, omrSbd, omrCode, sheetMode, priority = true, onStatus } = opts || {};
    const activeCl = (state && state.classes) ? state.classes.find((c) => c.id === activeClassId) : null;
    const defaultClassName = activeCl ? activeCl.name : '';

    // Chạy tách mực & cân bằng trắng trên Web Worker ngoài luồng chính để 0 lag!
    const prep = sourceCanvas ? await prepareTopHeaderCanvasesAsync(sourceCanvas, corners) : null;
    const headerPreviewDataUrl = prep ? prep.headerPreviewDataUrl : '';

    try {
      // 1. OMR SBD đã xác minh vòng tròn thực -> khớp ngay 0ms
      if (omrSbd) {
        const hit = matchRosterBest(state, activeClassId, { studentId: omrSbd });
        if (hit) {
          return {
            studentId: hit.id, studentName: hit.name, className: hit.className,
            examCode: omrCode || '', source: 'omr-roster',
            idAutoFilledFromRoster: false, rejectedGibberish: false,
            headerPreviewDataUrl, confidence: hit.confidence
          };
        }
      }

      // 2. Tên tệp chứa mã SV / Họ tên khớp lớp
      const fnHit = extractFromFilename(filename, state, activeClassId);
      if (fnHit) {
        if (omrCode) fnHit.examCode = omrCode;
        fnHit.headerPreviewDataUrl = headerPreviewDataUrl;
        fnHit.rejectedGibberish = false;
        return fnHit;
      }

      // 3. Đẩy tác vụ AI qua hàng đợi song song giới hạn luồng (HKNWorkerPool.runAiTaskQueued)
      let geminiError = '';
      const execAi = async () => {
        let ocrRes = null;
        const apiKey = state && state.geminiApiKey ? String(state.geminiApiKey).trim() : '';

        if (prep && apiKey) {
          try {
            if (onStatus) onStatus('🧠 Gemini Vision AI đang ánh xạ Họ tên & Mã SV (<45KB)...');
            const rosterLines = activeCl && activeCl.students && activeCl.students.length
              ? activeCl.students.slice(0, 120).map((s) => `${s.id} | ${s.name}`).join('\n')
              : '';
            ocrRes = await runGeminiVisionHeader(prep.compactAiJpegDataUrl, apiKey, rosterLines, sheetMode || 'full');
          } catch (e) {
            geminiError = String(e && e.message || e);
            console.warn('[HKN-AI] Gemini Vision lỗi, chuyển sang đọc số/mực cục bộ:', e);
          }
        }

        if (prep && !ocrRes) {
          try {
            ocrRes = await runTesseractHeader(prep, onStatus);
          } catch (_) {
            return null;
          }
        }
        return ocrRes;
      };

      const ocrRes = (window.HKNWorkerPool && window.HKNWorkerPool.runAiTaskQueued)
        ? await window.HKNWorkerPool.runAiTaskQueued(execAi, Boolean(priority))
        : await execAi();

      if (!ocrRes) {
        return {
          studentId: omrSbd || '', studentName: '', className: defaultClassName,
          examCode: omrCode || '', source: 'fallback',
          idAutoFilledFromRoster: false, rejectedGibberish: false,
          headerPreviewDataUrl, confidence: 0
        };
      }

      // 4. Ánh xạ khép kín theo Danh sách lớp (Closed-Set Roster Mapping):
      const paperSbdBlank = !(omrSbd || ocrRes.studentId || ocrRes.matchedId);
      const matched = matchRosterBest(state, activeClassId, {
        matchedId: ocrRes.matchedId,
        matchedName: ocrRes.matchedName,
        studentId: ocrRes.studentId || omrSbd,
        studentName: ocrRes.studentName,
        nameLineText: ocrRes.nameLineText,
        sbdLineText: ocrRes.sbdLineText,
        digitZoneText: ocrRes.digitZoneText,
        cleanedTopStripText: ocrRes.cleanedTopStripText,
        className: ocrRes.className,
        filename
      });

      if (matched) {
        return {
          studentId: matched.id,
          studentName: matched.name,
          className: ocrRes.className || matched.className || defaultClassName,
          examCode: omrCode || ocrRes.examCode || '',
          handwrittenCode: ocrRes.examCode || '',
          source: `${ocrRes.source}+${matched.matchedBy}`,
          matchedBy: matched.matchedBy,
          rosterVerified100: true,
          rawReadId: ocrRes.studentId || '',
          rawReadName: ocrRes.studentName || '',
          idAutoFilledFromRoster: paperSbdBlank,
          copiedFromSheet: true,
          rejectedGibberish: false,
          headerPreviewDataUrl,
          confidence: matched.confidence,
          rawText: ocrRes.rawText
        };
      }

      // 5. LẤY TRỰC TIẾP HỌ TÊN & MÃ SV GHI TRÊN PHIẾU GỐC (ưu tiên nguyên văn từ ảnh gốc!)
      // - Nếu đọc từ Gemini Vision AI: chấp nhận trực tiếp raw_name hợp lệ (>= 2 từ không chứa ký tự rác)
      // - Nếu đọc từ Tesseract offline: bắt buộc qua Bộ lọc chống chữ rác (Gibberish Gate)
      const candidateRawName = ocrRes.studentName || '';
      const isFromGemini = ocrRes.source === 'gemini-vision';
      const nameIsValid = isFromGemini
        ? (candidateRawName.length >= 4 && candidateRawName.split(/\s+/).length >= 2 && !/[,;:!@#$%^&*()_=+<>?/\\|~\d]/.test(candidateRawName))
        : isPlausibleVietnameseName(candidateRawName);
      const safeName = nameIsValid ? candidateRawName : '';
      const rejectedGibberish = Boolean(candidateRawName && !nameIsValid);
      const safeId = omrSbd || ocrRes.studentId || '';

      const hasActiveRoster = Boolean(activeCl && Array.isArray(activeCl.students) && activeCl.students.length > 0);
      // Nếu giáo viên ĐÃ tạo danh sách lớp mà kết quả đọc từ phiếu KHÔNG trùng khớp 100% với học viên nào trong lớp:
      // - Chỉ hiển thị dữ liệu đọc trực tiếp từ Gemini Vision (có gắn cờ rosterVerified100: false để cảnh báo giáo viên)
      // - Nếu từ Tesseract offline không khớp DS lớp -> giữ trống sạch để tránh đẩy nhầm sai tên/mã SV!
      const allowUnmatchedFill = !hasActiveRoster || isFromGemini;
      return {
        studentId: allowUnmatchedFill ? safeId : '',
        studentName: allowUnmatchedFill ? safeName : '',
        className: ocrRes.className || defaultClassName,
        examCode: omrCode || ocrRes.examCode || '',
        handwrittenCode: ocrRes.examCode || '',
        source: ocrRes.source,
        rosterVerified100: false,
        hasActiveRoster,
        rawReadId: safeId,
        rawReadName: safeName,
        idAutoFilledFromRoster: false,
        copiedFromSheet: allowUnmatchedFill && Boolean(safeName || safeId),
        rejectedGibberish,
        geminiError,
        headerPreviewDataUrl,
        confidence: (allowUnmatchedFill && (safeName || safeId)) ? 0.72 : 0,
        rawText: ocrRes.rawText
      };
    } finally {
      releasePrepCanvases(prep);
    }
  }


  // Kiểm tra kết nối 1 chạm cho AI Vision API Key (hỗ trợ Google Gemini AIza.../AQ.... & Groq miễn phí gsk_...)
  async function testGeminiApiKey(rawKey) {
    const key = String(rawKey || '').trim();
    if (!key) {
      return {
        ok: false,
        code: 'EMPTY',
        message: 'Chưa có mã Key. Hãy dán mã Google Gemini (AIza... / AQ....) hoặc Groq miễn phí (gsk_...) rồi bấm Kiểm tra.'
      };
    }
    if (!isValidGeminiKeyFormat(key)) {
      return {
        ok: false,
        code: 'FORMAT',
        message: 'Định dạng Key chưa đúng (phải bắt đầu bằng "AIza...", "AQ...." hoặc "gsk_...", không chứa khoảng trắng).'
      };
    }

    cachedKeyModels.delete(key);
    cachedKeyRoute.delete(key);

    const t0 = Date.now();
    const discovered = await discoverModelsForKey(key);
    const models = (discovered && discovered.length)
      ? discovered
      : ['gemini-2.5-flash-lite', 'gemini-2.5-flash', 'gemini-flash-lite-latest', 'gemini-flash-latest', 'gemini-2.0-flash-lite', 'gemini-2.0-flash', 'gemma-3-27b-it', 'gemma-3-12b-it'];
    const endpoints = buildCandidateEndpoints(key);

    // Kiểm tra nhanh cho Groq Vision (gsk_...)
    if (endpoints[0] && endpoints[0].isOpenAiCompat) {
      const ep = endpoints[0];
      let lastSt = 0, lastDt = '';
      for (const mdl of models) {
        const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
        const timer = controller ? setTimeout(() => controller.abort(), 12000) : null;
        try {
          const body = JSON.stringify({ model: mdl, max_tokens: 16, temperature: 0, messages: [{ role: 'user', content: 'Reply OK' }] });
          const opts = { method: 'POST', headers: ep.headers, body };
          if (controller) opts.signal = controller.signal;
          const res = await fetch(ep.buildUrl(mdl), opts);
          if (timer) clearTimeout(timer);
          if (res.ok) {
            const latencyMs = Math.max(1, Date.now() - t0);
            cachedKeyRoute.set(key, { endpointName: ep.name, model: mdl });
            return {
              ok: true,
              code: '200',
              model: `${mdl} (${ep.name})`,
              latencyMs,
              message: `✓ Kết nối thành công qua Groq Vision miễn phí! Mô hình ${mdl} phản hồi trong ${latencyMs} ms — Sẵn sàng đọc chữ viết tay.`
            };
          }
          lastSt = res.status;
          try {
            const ej = await res.json();
            if (ej && ej.error && ej.error.message) lastDt = String(ej.error.message).slice(0, 140);
          } catch (_) {}
          if (res.status === 401 || res.status === 403) break;
        } catch (err) {
          if (timer) clearTimeout(timer);
          return { ok: false, code: 'NETWORK', message: `Không kết nối được Groq API (${(err && err.message) || err}).` };
        }
      }
      return { ok: false, code: String(lastSt || 'ERR'), message: `Lỗi Groq API (${lastSt}): ${lastDt || 'Kiểm tra lại mã gsk_...'}` };
    }

    const pingPayload = JSON.stringify({
      contents: [{ role: 'user', parts: [{ text: 'Reply OK' }] }],
      generationConfig: { maxOutputTokens: 32, temperature: 0 }
    });

    let bestStatus = 0;
    let bestDetail = '';
    let networkErr = '';
    const triedLog = [];

    for (const ep of endpoints) {
      let epAuthFailed = false;
      for (const mdl of models) {
        if (ep.name === 'Vertex Express' && mdl.toLowerCase().startsWith('gemma')) continue;
        const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
        const timer = controller ? setTimeout(() => controller.abort(), 11000) : null;
        try {
          const url = ep.buildUrl(mdl);
          const fetchOpts = { method: 'POST', headers: ep.headers, body: pingPayload };
          if (controller) fetchOpts.signal = controller.signal;
          const res = await fetch(url, fetchOpts);
          if (timer) clearTimeout(timer);

          if (res.ok) {
            const latencyMs = Math.max(1, Date.now() - t0);
            cachedKeyRoute.set(key, { endpointName: ep.name, model: mdl });
            const discNote = (discovered && discovered.length) ? ` · Dò thấy ${discovered.length} mô hình` : '';
            return {
              ok: true,
              code: '200',
              model: `${mdl} (${ep.name})`,
              latencyMs,
              message: `✓ Kết nối thành công qua ${ep.name}! Mô hình ${mdl} phản hồi trong ${latencyMs} ms${discNote} — Sẵn sàng đọc chữ viết tay.`
            };
          }

          let detail = '';
          try {
            const errJson = await res.json();
            if (errJson && errJson.error && errJson.error.message) {
              detail = String(errJson.error.message).slice(0, 130);
            }
          } catch (_) {}

          triedLog.push(`${mdl}:${res.status}`);
          if (!bestStatus || bestStatus === 404 || (res.status === 429 && bestStatus !== 429)) {
            bestStatus = res.status;
            bestDetail = detail;
          }
          if (res.status === 401 || res.status === 403) {
            epAuthFailed = true;
            break;
          }
        } catch (err) {
          if (timer) clearTimeout(timer);
          networkErr = (err && err.name === 'AbortError') ? 'Hết thời gian chờ' : String((err && err.message) || err);
          break;
        }
      }
      if (networkErr && !bestStatus) break;
      if (epAuthFailed) continue;
    }

    if (networkErr && !bestStatus) {
      return {
        ok: false,
        code: 'NETWORK',
        message: `Không kết nối được tới máy chủ Google AI (${networkErr}). Kiểm tra 4G/Wi-Fi hoặc mở trực tiếp bằng Chrome/Safari ngoài Zalo.`
      };
    }

    const statusHints = {
      400: 'Lỗi 400: Mã Key không hợp lệ hoặc bị dán thiếu/thừa ký tự.',
      401: 'Lỗi 401: Mã Key sai hoặc đã bị xóa.',
      403: 'Lỗi 403: Key bị từ chối quyền truy cập API.',
      404: 'Lỗi 404: Không tìm thấy mô hình khả dụng trên dự án của Key.',
      429: 'Lỗi 429: Google AI Studio đang đặt hạn mức miễn phí = 0 cho dự án này (xem mục Rate Limit bên trái Google AI Studio), hoặc dùng miễn phí không cần thẻ bằng mã Groq (gsk_...) tại console.groq.com/keys.'
    };
    const baseMsg = statusHints[bestStatus] || `Lỗi HTTP ${bestStatus || 'không xác định'} khi kết nối AI API.`;
    const triedShort = triedLog.length ? ` [Đã thử: ${triedLog.slice(0, 5).join(', ')}]` : '';
    return {
      ok: false,
      code: String(bestStatus || 'ERR'),
      detail: bestDetail,
      message: baseMsg + triedShort
    };
  }

  window.HKNAiOcr = {
    testGeminiApiKey,
    removeDiacritics,
    isPlausibleVietnameseName,
    matchStudentByName,
    matchRosterBest,
    getSuggestedUngradedStudents,
    extractFromFilename,
    prepareTopHeaderCanvases,
    prepareTopHeaderCanvasesAsync,
    scanHeaderInfoWithAI
  };
})();
