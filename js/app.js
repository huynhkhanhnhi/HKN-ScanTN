(function () {
  const $ = (id) => document.getElementById(id);
  const OPTIONS = ['A', 'B', 'C', 'D'];
  const SUB_LABELS = ['a)', 'b)', 'c)', 'd)'];
  const isMobileDevice = () => /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent || '') || window.innerWidth <= 820;
  const isInAppBrowser = () => /Zalo|FBAN|FBAV|FB_IAB|Instagram|Line\/|MicroMessenger|Messenger/i.test(navigator.userAgent || '');

  let state = window.HKNStorage.loadState();
  let currentView = 'vHome';
  let viewHistory = [];
  let activeExamId = state.exams[0] ? state.exams[0].id : null;
  let activeClassId = state.classes[0] ? state.classes[0].id : null;
  let activeKeyIndex = 0;

  // Trạng thái quét OMR
  let sourceCanvas = document.createElement('canvas');
  let hasLoadedImage = false;
  let corners = null;
  let cornerMethod = '';
  let draggingCorner = -1;
  let lastAnalysis = null;
  let currentStudentAns = { p1: [], p2: [], p3: [] };
  let scanViewMode = 'flat'; // 'flat' (ảnh đã nắn phẳng 4 góc) hoặc 'orig' (ảnh gốc để kéo tay 4 chấm)

  // Hàng đợi nhiều ảnh / trang PDF phiếu (bảo lưu toàn bộ chỉnh sửa khi Bỏ qua & quay lại!)
  let batchFiles = [];
  let batchCache = [];
  let batchIndex = 0;
  let currentScanToken = 0;
  let activeAiOcrPromise = null;
  let activeAiOcrToken = 0;
  let prefetchGeneration = 0;
  const prefetchInProgress = new Set();

  // Camera OMR 4 góc toàn màn hình (HKN-ScanTN) & QR
  let camStream = null;
  let camLiveTimer = 0;
  let camLiveLockCount = 0;
  let camTorchOn = false;
  let camDeviceIds = [];
  let camDeviceIdx = 0;
  let camScratchCanvas = document.createElement('canvas');
  let camLastRoiRel = null;
  let camLastFoundRel = null;
  let camRenderRaf = 0;
  let camKeepAliveTimer = 0;
  let camWakeLock = null;
  let camOpenedAt = 0;
  let camPrevQuadScreen = null;
  let camLastLiveResult = null;
  let camActiveDeviceId = '';
  let camRestarting = false;
  let currentLoadedFilename = '';
  let calibAiAutoResult = null;
  let qrCamStream = null;
  let qrScanRaf = 0;
  let deferredInstallPrompt = null;
  let pendingImportItems = [];

  // Trạng thái bộ căn chỉnh mẫu phiếu tự tải từ máy tính
  let calibImg = null;
  let calibDataUrl = '';
  let calibCorners = null;
  let calibDragIdx = -1;

  function toast(msg) {
    const el = $('toast');
    el.textContent = msg;
    el.classList.add('show');
    clearTimeout(toast._t);
    toast._t = setTimeout(() => el.classList.remove('show'), 3300);
  }

  function escHtml(s) {
    return String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }

  function getActiveExam() {
    let ex = state.exams.find((e) => e.id === activeExamId);
    if (!ex && state.exams.length) { ex = state.exams[0]; activeExamId = ex.id; }
    return ex || null;
  }

  function getActiveClass() {
    let cl = state.classes.find((c) => c.id === activeClassId);
    if (!cl && state.classes.length) { cl = state.classes[0]; activeClassId = cl.id; }
    return cl || null;
  }

  function getClassById(id) { return state.classes.find((c) => c.id === id) || null; }

  function resolveImgSrc(src) {
    if (!src) return '';
    return window.HKNTemplates && window.HKNTemplates.resolveAssetUrl
      ? window.HKNTemplates.resolveAssetUrl(src)
      : src;
  }

  function attachImgFallback(imgEl, rawSrc) {
    if (!imgEl || !rawSrc || String(rawSrc).startsWith('data:')) return;
    let tried = 0;
    imgEl.addEventListener('error', () => {
      if (tried >= 2) return;
      tried++;
      const clean = String(rawSrc).replace(/^\.?\/+/, '');
      const sep = clean.includes('?') ? '&' : '?';
      if (tried === 1) imgEl.src = './' + encodeURI(clean) + sep + 'v=' + window.HKN_CONFIG.version;
      else imgEl.src = `https://raw.githubusercontent.com/${window.HKN_CONFIG.githubUser}/${window.HKN_CONFIG.githubRepo}/main/${encodeURI(clean)}`;
    });
  }

  function persist() {
    const p = window.HKNStorage.saveState(state);
    updateHomeSummary();
    const ex = getActiveExam();
    if (ex) {
      $('cntKeys').textContent = ex.keys.length;
      $('cntResults').textContent = ex.results.length;
    }
    return p;
  }

  function findKeyByCode(exam, code) {
    if (!exam) return null;
    const clean = String(code || '').trim();
    if (!clean) return null;
    const exact = exam.keys.find((k) => String(k.code).trim() === clean);
    if (exact) return exact;
    const strip = clean.replace(/^0+/, '');
    if (strip) {
      const m = exam.keys.filter((k) => String(k.code).trim().replace(/^0+/, '') === strip);
      if (m.length === 1) return m[0];
    }
    return null;
  }

  function lookupStudentInExam(exam, rawId) {
    const clean = String(rawId || '').trim().toLowerCase();
    if (!clean) return null;
    const stripped = clean.replace(/^0+/, '');
    const pool = [];
    if (exam && exam.classId) {
      const cl = getClassById(exam.classId);
      if (cl) pool.push(...cl.students);
    }
    state.classes.forEach((c) => { if (!exam || c.id !== exam.classId) pool.push(...c.students); });
    const exact = pool.find((s) => String(s.id).trim().toLowerCase() === clean);
    if (exact) return exact;
    if (stripped) return pool.find((s) => String(s.id).trim().toLowerCase().replace(/^0+/, '') === stripped) || null;
    return null;
  }

  function applyTheme() {
    const dark = state.theme === 'dark';
    document.body.classList.toggle('dark', dark);
    $('btnThemeTop').textContent = dark ? '☀️' : '🌙';
  }

  function updateHomeSummary() {
    const graded = state.exams.reduce((s, e) => s + (e.results ? e.results.length : 0), 0);
    const tplCnt = window.HKNTemplates.getAllTemplates(state).length;
    $('homeQuickStats').textContent = `${state.exams.length} bài thi · ${tplCnt} mẫu phiếu · ${graded} bài đã chấm`;
  }

  // ==========================================
  // ĐIỀU HƯỚNG & DRAWER
  // ==========================================
  const VIEW_META = {
    vHome: { title: 'HKN-ScanTN - Chấm thi Trắc nghiệm', sub: 'Chấm nhanh · Chính xác · Tiết kiệm thời gian' },
    vExams: { title: 'Kiểm tra & Tạo bài mới', sub: 'Chọn bài kiểm tra hoặc tạo mới theo cấu trúc 3 phần' },
    vExamDetail: { title: 'Chi tiết Bài kiểm tra', sub: 'Quét phiếu · Đáp án · Lịch sử · Thống kê' },
    vSheets: { title: 'Phiếu trả lời & Tải mẫu phiếu', sub: '4 mẫu PDF chuẩn + Tải mẫu phiếu riêng từ máy tính' },
    vClasses: { title: 'Quản lý Lớp học', sub: 'Tự động khớp Họ tên theo Số báo danh' },
    vTemplates: { title: 'Mẫu file Excel & Word', sub: 'Tải nhanh các tệp mẫu hướng dẫn chấm & danh sách lớp' },
    vShareData: { title: 'Chia sẻ và nhận dữ liệu', sub: 'Sao lưu & đồng bộ giữa máy tính và điện thoại' },
    vShareImages: { title: 'Chia sẻ ảnh phiếu', sub: 'Thư viện ảnh bài thi đã chấm kèm điểm số' },
    vSettings: { title: 'Cài đặt hệ thống', sub: 'Ngưỡng nhận diện ô đậm · Giao diện · Thông tin tác giả' }
  };

  function navigateTo(viewId, pushHistory = true) {
    if (currentView === 'vExamDetail' && viewId !== 'vExamDetail') stopCamera();
    if (pushHistory && currentView && currentView !== viewId) viewHistory.push(currentView);
    currentView = viewId;
    document.querySelectorAll('.view-section').forEach((s) => s.classList.toggle('active', s.id === viewId));
    $('btnBack').style.display = viewId === 'vHome' ? 'none' : 'inline-flex';
    const meta = VIEW_META[viewId] || VIEW_META.vHome;
    $('hdrTitle').textContent = (viewId === 'vExamDetail' && getActiveExam()) ? getActiveExam().name : meta.title;
    $('hdrSub').textContent = meta.sub;
    closeDrawer();
    window.scrollTo({ top: 0, behavior: 'instant' });

    if (viewId === 'vExams') renderExamsView();
    if (viewId === 'vExamDetail') renderExamDetail();
    if (viewId === 'vSheets') renderTemplatesView();
    if (viewId === 'vClasses') renderClassesView();
    if (viewId === 'vShareImages') renderGalleryView();
    if (viewId === 'vSettings') syncSettingsInputs();
  }

  function goBack() {
    if (viewHistory.length) navigateTo(viewHistory.pop(), false);
    else navigateTo('vHome', false);
  }
  function openDrawer() { $('drawerOverlay').classList.add('open'); $('drawerPanel').classList.add('open'); }
  function closeDrawer() { $('drawerOverlay').classList.remove('open'); $('drawerPanel').classList.remove('open'); }

  // ==========================================
  // 1. KIỂM TRA & FORM TẠO BÀI MỚI (SÁT MẪU 100%)
  // ==========================================
  function populateTemplateSelect(selEl, selectedId) {
    const all = window.HKNTemplates.getAllTemplates(state);
    selEl.innerHTML = '';
    all.forEach((t) => {
      const opt = document.createElement('option');
      opt.value = t.id;
      opt.textContent = `${t.name}${t.builtin ? '' : ' (Tự tải)'}`;
      selEl.appendChild(opt);
    });
    if (selectedId && all.some((t) => t.id === selectedId)) selEl.value = selectedId;
  }

  function populateClassSelect(selEl, selectedId) {
    selEl.innerHTML = '<option value="">— Để trống —</option>';
    state.classes.forEach((c) => {
      const opt = document.createElement('option');
      opt.value = c.id;
      opt.textContent = `${c.name} (${c.students.length} HV)`;
      selEl.appendChild(opt);
    });
    if (selectedId && state.classes.some((c) => c.id === selectedId)) selEl.value = selectedId;
  }

  function updateCreateExamFormLimits() {
    const tpl = window.HKNTemplates.getTemplateById(state, $('newExamTemplate').value);
    $('lblMaxP1').textContent = tpl.maxP1;
    $('lblMaxP2').textContent = tpl.maxP2;
    $('lblMaxP3').textContent = tpl.maxP3;
    $('newP1Count').max = tpl.maxP1;
    $('newP2Count').max = tpl.maxP2;
    $('newP3Count').max = tpl.maxP3;
    if (Number($('newP1Count').value) > tpl.maxP1) $('newP1Count').value = tpl.maxP1;
    if (Number($('newP2Count').value) > tpl.maxP2) $('newP2Count').value = tpl.maxP2;
    if (Number($('newP3Count').value) > tpl.maxP3) $('newP3Count').value = tpl.maxP3;
    recalcCreateTotal();
  }

  function recalcCreateTotal() {
    const st = {
      p1Count: Number($('newP1Count').value) || 0,
      p1Points: Number($('newP1Points').value) || 0,
      p2Count: Number($('newP2Count').value) || 0,
      p2Pts: [
        Number($('newP2Pt1').value) || 0,
        Number($('newP2Pt2').value) || 0,
        Number($('newP2Pt3').value) || 0,
        Number($('newP2Pt4').value) || 0
      ],
      p3Count: Number($('newP3Count').value) || 0,
      p3Points: Number($('newP3Points').value) || 0
    };
    const tot = window.HKNStorage.computeExamMaxTotal(st);
    $('newExamTotalScore').textContent = Number.isInteger(tot) ? String(tot) : tot.toFixed(2);
  }

  function renderExamsView() {
    populateTemplateSelect($('newExamTemplate'), $('newExamTemplate').value || 'tpl_bgd4');
    populateClassSelect($('newExamClass'), $('newExamClass').value || '');
    if (!$('newExamDate').value) $('newExamDate').value = new Date().toISOString().slice(0, 10);
    updateCreateExamFormLimits();

    const container = $('examListContainer');
    container.innerHTML = '';
    if (!state.exams.length) {
      container.innerHTML = '<div class="alert alert-info">Chưa có bài kiểm tra nào. Hãy điền thông tin ở khung <b>Tạo bài mới</b> bên cạnh.</div>';
      return;
    }

    state.exams.forEach((ex) => {
      const tpl = window.HKNTemplates.getTemplateById(state, ex.templateId);
      const cl = getClassById(ex.classId);
      const st = ex.structure;
      const totPts = window.HKNStorage.computeExamMaxTotal(st);
      const div = document.createElement('div');
      div.className = 'list-card';
      div.innerHTML = `
        <div>
          <div class="list-card-title">${escHtml(ex.name)}</div>
          <div class="list-card-meta">
            Mẫu: <b>${escHtml(tpl.name)}</b> (MĐ ${ex.codeDigits} số · ${ex.sheetMode === 'cut' ? 'Cắt phách' : 'Đầy đủ'}) ·
            Cấu trúc: ${st.p1Count}-${st.p2Count}-${st.p3Count} (${totPts}đ)
          </div>
          <div class="list-card-meta">
            Lớp: <b>${escHtml(cl ? cl.name : 'Để trống')}</b> · ${ex.keys.length} mã đề · <b>${ex.results.length}</b> bài đã chấm · ${escHtml(ex.createdDate)}
          </div>
        </div>
        <div class="btn-group">
          <button class="btn btn-primary btn-sm" data-open="${ex.id}">Mở chấm ▶</button>
          <button class="btn btn-danger btn-sm" data-del="${ex.id}">🗑</button>
        </div>
      `;
      div.addEventListener('click', (ev) => {
        if (ev.target.closest('[data-del]')) return;
        activeExamId = ex.id;
        activeKeyIndex = 0;
        resetScannerState();
        navigateTo('vExamDetail');
      });
      div.querySelector('[data-del]').addEventListener('click', (ev) => {
        ev.stopPropagation();
        if (!confirm(`Xóa bài kiểm tra "${ex.name}"?`)) return;
        state.exams = state.exams.filter((x) => x.id !== ex.id);
        if (!state.exams.length) state.exams.push(window.HKNStorage.createDefaultExam());
        activeExamId = state.exams[0].id;
        persist();
        renderExamsView();
        toast('Đã xóa bài kiểm tra');
      });
      container.appendChild(div);
    });
  }

  function initCreateExamEvents() {
    $('newExamTemplate').addEventListener('change', updateCreateExamFormLimits);
    ['newP1Count', 'newP1Points', 'newP2Count', 'newP2Pt1', 'newP2Pt2', 'newP2Pt3', 'newP2Pt4', 'newP3Count', 'newP3Points'].forEach((id) => {
      $(id).addEventListener('input', recalcCreateTotal);
    });

    $('btnCreateExamConfirm').addEventListener('click', () => {
      const name = $('newExamName').value.trim();
      if (!name) { toast('Vui lòng nhập Tên bài kiểm tra!'); $('newExamName').focus(); return; }
      const tpl = window.HKNTemplates.getTemplateById(state, $('newExamTemplate').value);
      const codeDigits = Number((document.querySelector('input[name="newCodeDigits"]:checked') || {}).value) === 3 ? 3 : 4;
      const sheetMode = (document.querySelector('input[name="newSheetMode"]:checked') || {}).value === 'cut' ? 'cut' : 'full';
      const st = {
        p1Count: Math.min(tpl.maxP1, Math.max(0, Number($('newP1Count').value) || 0)),
        p1Points: Math.max(0, Number($('newP1Points').value) || 0),
        p2Count: Math.min(tpl.maxP2, Math.max(0, Number($('newP2Count').value) || 0)),
        p2Pts: [
          Number($('newP2Pt1').value) || 0,
          Number($('newP2Pt2').value) || 0,
          Number($('newP2Pt3').value) || 0,
          Number($('newP2Pt4').value) || 0
        ],
        p3Count: Math.min(tpl.maxP3, Math.max(0, Number($('newP3Count').value) || 0)),
        p3Points: Math.max(0, Number($('newP3Points').value) || 0)
      };

      const newExam = {
        id: 'exam_' + Date.now(),
        name,
        templateId: tpl.id,
        codeDigits,
        sheetMode,
        classId: $('newExamClass').value,
        createdDate: $('newExamDate').value || new Date().toISOString().slice(0, 10),
        structure: st,
        keys: [],
        results: []
      };
      state.exams.unshift(newExam);
      activeExamId = newExam.id;
      activeKeyIndex = 0;
      $('newExamName').value = '';
      persist();
      resetScannerState();
      navigateTo('vExamDetail');
      switchExamPane('paneKeys');
      toast(`Đã tạo bài "${name}" (${tpl.name}) — Hãy nạp đáp án bằng Word/Excel/QR hoặc thủ công!`);
    });
  }

  // ==========================================
  // 2. CHI TIẾT BÀI KIỂM TRA (4 PHÂN HỆ)
  // ==========================================
  function switchExamPane(paneId) {
    document.querySelectorAll('.sub-tab').forEach((b) => b.classList.toggle('active', b.dataset.pane === paneId));
    document.querySelectorAll('.exam-pane').forEach((p) => p.classList.toggle('active', p.id === paneId));
    if (paneId !== 'paneScan') stopCamera();
    if (paneId === 'paneKeys') renderKeyList();
    if (paneId === 'paneResults') renderResultsTable();
    if (paneId === 'paneStats') renderStats();
  }

  function renderExamDetail() {
    const ex = getActiveExam();
    if (!ex) return;
    const tpl = window.HKNTemplates.getTemplateById(state, ex.templateId);
    const st = ex.structure;
    const tot = window.HKNStorage.computeExamMaxTotal(st);

    $('hdrTitle').textContent = ex.name;
    $('detailExamName').textContent = ex.name;
    $('detailExamMeta').textContent =
      `Phiếu: ${tpl.name} · Mã đề ${ex.codeDigits} số (${ex.sheetMode === 'cut' ? 'Cắt phách' : 'Đầy đủ'}) · ` +
      `Cấu trúc: P.I(${st.p1Count}c/${st.p1Points}đ) · P.II(${st.p2Count}c) · P.III(${st.p3Count}c/${st.p3Points}đ) = ${tot}đ`;

    populateTemplateSelect($('detailExamTemplateSelect'), ex.templateId);
    if ($('detailExamSheetModeSelect')) $('detailExamSheetModeSelect').value = ex.sheetMode === 'cut' ? 'cut' : 'full';
    populateClassSelect($('detailExamClassSelect'), ex.classId);
    $('cntKeys').textContent = ex.keys.length;
    $('cntResults').textContent = ex.results.length;

    renderExamCodeSelectors();
    renderKeyList();
    renderResultsTable();
  }

  // ==========================================
  // 2A. ĐÁP ÁN & MÃ ĐỀ (PHẦN I, II, III + QR/WORD/EXCEL)
  // ==========================================
  function renderExamCodeSelectors() {
    const ex = getActiveExam();
    const scanSel = $('scanExamCode');
    const filterSel = $('resultFilterCode');
    const prevScan = scanSel.value, prevFilter = filterSel.value;

    scanSel.innerHTML = '';
    filterSel.innerHTML = '<option value="">Tất cả mã đề</option>';
    if (!ex || !ex.keys.length) {
      scanSel.innerHTML = '<option value="">-- Chưa có mã đề --</option>';
    } else {
      ex.keys.forEach((k) => {
        const o1 = document.createElement('option');
        o1.value = k.code; o1.textContent = `Mã đề ${k.code}`;
        scanSel.appendChild(o1);
        const o2 = document.createElement('option');
        o2.value = k.code; o2.textContent = `Mã đề ${k.code}`;
        filterSel.appendChild(o2);
      });
      if (ex.keys.some((k) => k.code === prevScan)) scanSel.value = prevScan;
      if (ex.keys.some((k) => k.code === prevFilter)) filterSel.value = prevFilter;
    }
  }

  function ensureKeyLength(key, st) {
    if (!Array.isArray(key.p1)) key.p1 = [];
    while (key.p1.length < st.p1Count) key.p1.push('A');
    if (!Array.isArray(key.p2)) key.p2 = [];
    while (key.p2.length < st.p2Count) key.p2.push(['Đ', 'S', 'Đ', 'S']);
    if (!Array.isArray(key.p3)) key.p3 = [];
    while (key.p3.length < st.p3Count) key.p3.push('');
  }

  function renderKeyList() {
    const ex = getActiveExam();
    const box = $('examCodeList');
    box.innerHTML = '';

    if (!ex || !ex.keys.length) {
      box.innerHTML = '<div class="alert alert-warning">Chưa có mã đề nào. Hãy bấm <b>📂 Nhập từ File Word/Excel</b>, <b>🖼 Nạp ảnh QR</b> hoặc <b>+ Thêm mã đề thủ công</b>.</div>';
      $('keyEditorWrap').innerHTML = '';
      $('keyQrText').textContent = '';
      $('keyBalanceInfo').textContent = '';
      renderExamCodeSelectors();
      return;
    }

    if (activeKeyIndex < 0 || activeKeyIndex >= ex.keys.length) activeKeyIndex = 0;

    ex.keys.forEach((k, idx) => {
      const div = document.createElement('div');
      div.className = 'list-card' + (idx === activeKeyIndex ? ' active' : '');
      const p1Valid = (k.p1 || []).slice(0, ex.structure.p1Count).filter((a) => OPTIONS.includes(a)).length;
      div.innerHTML = `
        <div>
          <div class="list-card-title" style="color:var(--primary-dark)">Mã đề ${escHtml(k.code)}</div>
          <div class="list-card-meta">P.I: ${p1Valid}/${ex.structure.p1Count} · P.II: ${ex.structure.p2Count} câu · P.III: ${ex.structure.p3Count} câu</div>
        </div>
        <span style="font-size:0.8rem;font-weight:800;color:var(--primary)">${idx === activeKeyIndex ? '● Đang sửa' : 'Chọn'}</span>
      `;
      div.addEventListener('click', () => { activeKeyIndex = idx; renderKeyList(); });
      box.appendChild(div);
    });

    loadActiveKeyIntoEditor();
    renderExamCodeSelectors();
  }

  function loadActiveKeyIntoEditor() {
    const ex = getActiveExam();
    const key = ex && ex.keys[activeKeyIndex];
    if (!key) return;
    const st = ex.structure;
    ensureKeyLength(key, st);

    $('keyCodeInput').value = key.code;
    $('keyQuickInput').value = key.p1.slice(0, st.p1Count).join('');

    const cnt = { A: 0, B: 0, C: 0, D: 0 };
    key.p1.slice(0, st.p1Count).forEach((a) => { if (cnt[a] !== undefined) cnt[a]++; });
    const pct = (n) => st.p1Count ? Math.round((n / st.p1Count) * 100) : 0;
    $('keyBalanceInfo').innerHTML = st.p1Count > 0
      ? `Cân bằng Phần I (${st.p1Count} câu): <b>A</b> ${cnt.A}(${pct(cnt.A)}%) · <b>B</b> ${cnt.B}(${pct(cnt.B)}%) · <b>C</b> ${cnt.C}(${pct(cnt.C)}%) · <b>D</b> ${cnt.D}(${pct(cnt.D)}%)`
      : '';

    const wrap = $('keyEditorWrap');
    wrap.innerHTML = '';

    // Phần I
    if (st.p1Count > 0) {
      const h1 = document.createElement('div');
      h1.style.cssText = 'font-weight:800;font-size:0.86rem;color:var(--primary-dark);margin:6px 0';
      h1.textContent = `PHẦN I — Trắc nghiệm nhiều lựa chọn (${st.p1Count} câu · ${st.p1Points} điểm)`;
      wrap.appendChild(h1);
      const g1 = document.createElement('div');
      g1.className = 'key-grid';
      for (let i = 0; i < st.p1Count; i++) {
        const row = document.createElement('div');
        row.className = 'q-item';
        row.innerHTML = `<span class="q-num">${String(i + 1).padStart(2, '0')}</span><div class="q-opts"></div>`;
        const ow = row.querySelector('.q-opts');
        OPTIONS.forEach((o) => {
          const b = document.createElement('button');
          b.type = 'button';
          b.className = 'opt-pill' + (key.p1[i] === o ? ' selected' : '');
          b.textContent = o;
          b.addEventListener('click', () => { key.p1[i] = o; persist(); loadActiveKeyIntoEditor(); });
          ow.appendChild(b);
        });
        g1.appendChild(row);
      }
      wrap.appendChild(g1);
    }

    // Phần II
    if (st.p2Count > 0) {
      const h2 = document.createElement('div');
      h2.style.cssText = 'font-weight:800;font-size:0.86rem;color:var(--primary-dark);margin:12px 0 6px';
      h2.textContent = `PHẦN II — Trắc nghiệm Đúng / Sai (${st.p2Count} câu)`;
      wrap.appendChild(h2);
      const g2 = document.createElement('div');
      g2.className = 'key-grid';
      for (let q = 0; q < st.p2Count; q++) {
        const card = document.createElement('div');
        card.className = 'p2-card';
        card.innerHTML = `<div style="font-weight:800;font-size:0.82rem;color:var(--primary-dark)">Câu ${q + 1}</div>`;
        for (let s = 0; s < 4; s++) {
          const r = document.createElement('div');
          r.className = 'p2-row';
          r.innerHTML = `<span>${SUB_LABELS[s]}</span><div class="q-opts"></div>`;
          const ow = r.querySelector('.q-opts');
          ['Đ', 'S'].forEach((v) => {
            const b = document.createElement('button');
            b.type = 'button';
            b.className = 'opt-pill' + (key.p2[q][s] === v ? ' selected' : '');
            b.textContent = v;
            b.addEventListener('click', () => { key.p2[q][s] = v; persist(); loadActiveKeyIntoEditor(); });
            ow.appendChild(b);
          });
          card.appendChild(r);
        }
        g2.appendChild(card);
      }
      wrap.appendChild(g2);
    }

    // Phần III
    if (st.p3Count > 0) {
      const h3 = document.createElement('div');
      h3.style.cssText = 'font-weight:800;font-size:0.86rem;color:var(--primary-dark);margin:12px 0 6px';
      h3.textContent = `PHẦN III — Trả lời ngắn / Điền số (${st.p3Count} câu · ${st.p3Points} điểm)`;
      wrap.appendChild(h3);
      const g3 = document.createElement('div');
      g3.className = 'form-row';
      for (let q = 0; q < st.p3Count; q++) {
        const f = document.createElement('div');
        f.className = 'field';
        f.innerHTML = `<label>Câu ${q + 1}</label><input type="text" value="${escHtml(key.p3[q] || '')}" placeholder="VD: -3,5" maxlength="5">`;
        f.querySelector('input').addEventListener('change', (ev) => {
          key.p3[q] = ev.target.value.trim();
          persist();
          $('keyQrText').textContent = window.HKNExporter.renderKeyQR($('keyQrCanvas'), key);
        });
        g3.appendChild(f);
      }
      wrap.appendChild(g3);
    }

    $('keyQrText').textContent = window.HKNExporter.renderKeyQR($('keyQrCanvas'), key);
  }

  // ---- XÁC NHẬN NHẬP ĐÁP ÁN (QR / WORD / EXCEL) ----
  function openImportConfirmModal(title, items, extraHtml = '') {
    const ex = getActiveExam();
    pendingImportItems = items;
    $('importModalTitle').textContent = title;
    let html = extraHtml;

    items.forEach((item, idx) => {
      const exists = ex ? ex.keys.some((k) => k.code === item.code) : false;
      const codeStatus = item.codeDetected
        ? '<span class="detect-pill ok">Tự nhận đúng mã đề</span>'
        : '<span class="detect-pill warn">Không ghi mã đề — giữ theo mã đang chọn (có thể sửa)</span>';
      const ov = exists
        ? `<span class="detect-pill warn">Cập nhật đè Mã đề ${escHtml(item.code)}</span>`
        : `<span class="detect-pill ok">Thêm mới Mã đề ${escHtml(item.code)}</span>`;
      const p1Txt = (item.p1 || []).map((a, i) => `${i + 1}.${a || '?'}`).join(' ');
      const p2Txt = (item.p2 && item.p2.length) ? `<div style="margin-top:4px"><b>P.II:</b> ${item.p2.map((q, i) => `C${i + 1}:${q.join('')}`).join(' · ')}</div>` : '';
      const p3Txt = (item.p3 && item.p3.length) ? `<div style="margin-top:4px"><b>P.III:</b> ${item.p3.map((v, i) => `C${i + 1}:${v}`).join(' · ')}</div>` : '';

      html += `
        <div class="import-preview-row">
          <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;margin-bottom:8px">
            <label style="display:flex;align-items:center;gap:8px;font-weight:800;cursor:pointer">
              <input type="checkbox" class="imp-check" data-idx="${idx}" checked style="width:18px;height:18px"> Lưu mã đề này
            </label>
            <div style="display:flex;gap:6px;flex-wrap:wrap">${codeStatus} ${ov}</div>
          </div>
          <div class="form-row" style="margin-bottom:8px">
            <div class="field"><label>Mã đề (kiểm tra &amp; sửa nếu cần)</label><input type="text" class="imp-code" data-idx="${idx}" value="${escHtml(item.code)}"></div>
            <div class="field"><label>Nguồn nhận diện</label><input type="text" value="P.I: ${(item.p1 || []).length}c · P.II: ${(item.p2 || []).length}c · P.III: ${(item.p3 || []).length}c (${escHtml(item.sourceNote || item.format || '')})" readonly></div>
          </div>
          <div style="font-family:Consolas,monospace;font-size:0.78rem;background:var(--surface);border:1px solid var(--border);padding:7px 9px;border-radius:8px;word-break:break-all">
            ${p1Txt || '(Không có P.I)'}${p2Txt}${p3Txt}
          </div>
        </div>
      `;
    });

    $('importModalBody').innerHTML = html;
    $('importModal').classList.add('open');
  }

  function closeImportModal() { $('importModal').classList.remove('open'); pendingImportItems = []; }

  function commitPendingImports() {
    const ex = getActiveExam();
    if (!ex || !pendingImportItems.length) { closeImportModal(); return; }
    let saved = 0, lastCode = null;
    pendingImportItems.forEach((item, idx) => {
      const chk = document.querySelector(`.imp-check[data-idx="${idx}"]`);
      if (!chk || !chk.checked) return;
      const codeInput = document.querySelector(`.imp-code[data-idx="${idx}"]`);
      const finalCode = (codeInput ? codeInput.value : item.code).trim();
      if (!finalCode) return;

      const existingIdx = ex.keys.findIndex((k) => k.code === finalCode);
      const prev = existingIdx >= 0 ? ex.keys[existingIdx] : null;
      const keyObj = {
        code: finalCode,
        p1: (item.p1 && item.p1.length) ? [...item.p1] : (prev ? [...prev.p1] : []),
        p2: (item.p2 && item.p2.length) ? JSON.parse(JSON.stringify(item.p2)) : (prev ? JSON.parse(JSON.stringify(prev.p2)) : window.HKNStorage.defaultP2Answers(ex.structure.p2Count)),
        p3: (item.p3 && item.p3.length) ? [...item.p3] : (prev ? [...prev.p3] : window.HKNStorage.defaultP3Answers(ex.structure.p3Count))
      };
      ensureKeyLength(keyObj, ex.structure);

      if (existingIdx >= 0) ex.keys[existingIdx] = keyObj;
      else ex.keys.push(keyObj);
      lastCode = finalCode;
      saved++;
    });

    ex.keys.sort((a, b) => String(a.code).localeCompare(String(b.code), 'vi', { numeric: true }));
    if (lastCode) activeKeyIndex = Math.max(0, ex.keys.findIndex((k) => k.code === lastCode));
    persist();
    renderExamDetail();
    closeImportModal();
    if (saved) toast(`Đã lưu thành công ${saved} mã đề (đang mở Mã đề ${lastCode})!`);
  }

  function handleDecodedQrString(rawText, filenameHint = '') {
    const ex = getActiveExam();
    const curKey = ex && ex.keys[activeKeyIndex];
    const editingCode = ($('keyCodeInput').value || (curKey ? curKey.code : '')).trim();
    const parsed = window.HKNImporters.parseQrAnswerPayload(rawText, editingCode, filenameHint);
    if (!parsed) { toast('Mã QR không chứa đáp án trắc nghiệm hợp lệ!'); return; }
    if (!parsed.code && ex) {
      let n = ex.keys.length + 1;
      while (ex.keys.some((k) => k.code === String(n).padStart(ex.codeDigits, '0'))) n++;
      parsed.code = String(n).padStart(ex.codeDigits, '0');
    }
    const rawBox = `<div class="alert alert-info" style="flex-direction:column;gap:4px"><div><b>Nội dung đọc từ mã QR:</b></div><div style="font-family:Consolas,monospace;font-size:0.78rem;word-break:break-all">${escHtml(rawText)}</div></div>`;
    openImportConfirmModal('Xác nhận Đáp án từ Mã QR', [parsed], rawBox);
  }

  async function startQrCameraScanner() {
    if (typeof window.jsQR === 'undefined') { toast('Cần mạng lần đầu để tải thư viện đọc mã QR.'); return; }
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      alert(location.protocol === 'file:' ? 'Trình duyệt khóa Camera trên file://. Hãy mở bản Web GitHub Pages (HTTPS) hoặc HKN-ScanTN.msi, hoặc dùng nút "🖼 Nạp đáp án từ ảnh QR"!' : 'Không hỗ trợ Camera.');
      return;
    }
    $('qrCamModal').classList.add('open');
    $('qrCamStatus').textContent = 'Đang mở Camera...';
    try {
      qrCamStream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment', width: { ideal: 1280 } }, audio: false });
      const v = $('qrCamVideo');
      v.setAttribute('playsinline', ''); v.setAttribute('webkit-playsinline', '');
      v.playsInline = true; v.muted = true; v.defaultMuted = true; v.controls = false;
      v.srcObject = qrCamStream;
      await v.play();
      $('qrCamStatus').textContent = 'Đưa mã QR đáp án vào khung...';
      const sc = document.createElement('canvas'), sctx = sc.getContext('2d', { willReadFrequently: true });
      const loop = () => {
        if (!qrCamStream) return;
        if (v.readyState === v.HAVE_ENOUGH_DATA && v.videoWidth > 0) {
          sc.width = v.videoWidth; sc.height = v.videoHeight;
          sctx.drawImage(v, 0, 0);
          const id = sctx.getImageData(0, 0, sc.width, sc.height);
          const qr = window.jsQR(id.data, sc.width, sc.height, { inversionAttempts: 'dontInvert' });
          if (qr && qr.data) { stopQrCameraScanner(); handleDecodedQrString(qr.data); return; }
        }
        qrScanRaf = requestAnimationFrame(loop);
      };
      qrScanRaf = requestAnimationFrame(loop);
    } catch (err) { $('qrCamStatus').textContent = 'Lỗi mở Camera: ' + (err.message || err); }
  }

  function stopQrCameraScanner() {
    cancelAnimationFrame(qrScanRaf);
    if (qrCamStream) { qrCamStream.getTracks().forEach((t) => t.stop()); qrCamStream = null; }
    $('qrCamModal').classList.remove('open');
  }

  function initKeyEvents() {
    $('btnNewKey').addEventListener('click', () => {
      const ex = getActiveExam();
      if (!ex) return;
      let n = ex.keys.length + 1;
      while (ex.keys.some((k) => k.code === String(n).padStart(ex.codeDigits, '0'))) n++;
      const code = String(n).padStart(ex.codeDigits, '0');
      const k = { code, p1: new Array(ex.structure.p1Count).fill('A'), p2: window.HKNStorage.defaultP2Answers(ex.structure.p2Count), p3: window.HKNStorage.defaultP3Answers(ex.structure.p3Count) };
      ex.keys.push(k);
      activeKeyIndex = ex.keys.length - 1;
      persist();
      renderKeyList();
      toast(`Đã tạo Mã đề ${code}. Bạn có thể nạp QR/Word/Excel hoặc bấm chọn đáp án.`);
    });

    $('btnLoadSampleKeys').addEventListener('click', () => {
      const ex = getActiveExam();
      if (!ex) return;
      window.HKNStorage.createSampleKeys(ex.structure.p1Count, ex.structure.p2Count, ex.structure.p3Count).forEach((sk) => {
        const code = ex.codeDigits === 3 ? sk.code.slice(-3) : sk.code;
        if (!ex.keys.some((k) => k.code === code)) ex.keys.push(Object.assign({}, sk, { code }));
      });
      ex.keys.sort((a, b) => String(a.code).localeCompare(String(b.code), 'vi', { numeric: true }));
      persist(); renderKeyList();
      toast('Đã nạp bộ đáp án mẫu!');
    });

    $('btnApplyQuickKey').addEventListener('click', () => {
      const ex = getActiveExam(), key = ex && ex.keys[activeKeyIndex];
      if (!key) return;
      const raw = $('keyQuickInput').value;
      const parsed = window.HKNImporters.parseQrAnswerPayload(raw, key.code);
      const letters = parsed && parsed.p1.length ? parsed.p1 : raw.toUpperCase().replace(/[^ABCD]/g, '').split('');
      if (!letters.length) { toast('Không tìm thấy ký tự A/B/C/D hợp lệ'); return; }
      for (let i = 0; i < ex.structure.p1Count; i++) if (letters[i]) key.p1[i] = letters[i];
      persist(); loadActiveKeyIntoEditor();
      toast(`Đã áp dụng ${Math.min(letters.length, ex.structure.p1Count)} đáp án Phần I cho Mã đề ${key.code}`);
    });

    $('btnSaveKey').addEventListener('click', () => {
      const ex = getActiveExam(), key = ex && ex.keys[activeKeyIndex];
      if (!key) return;
      const nc = $('keyCodeInput').value.trim();
      if (!nc) { toast('Nhập Mã đề!'); return; }
      if (ex.keys.some((k, i) => k.code === nc && i !== activeKeyIndex)) { toast(`Mã đề ${nc} đã tồn tại!`); return; }
      key.code = nc;
      persist(); renderKeyList();
      toast(`Đã lưu Mã đề ${nc}`);
    });

    $('btnDeleteKey').addEventListener('click', () => {
      const ex = getActiveExam();
      if (!ex || !ex.keys.length) return;
      const key = ex.keys[activeKeyIndex];
      if (!confirm(`Xóa Mã đề ${key.code}?`)) return;
      ex.keys.splice(activeKeyIndex, 1);
      activeKeyIndex = Math.max(0, activeKeyIndex - 1);
      persist(); renderKeyList();
      toast(`Đã xóa Mã đề ${key.code}`);
    });

    $('btnDownloadQr').addEventListener('click', () => {
      const ex = getActiveExam(), key = ex && ex.keys[activeKeyIndex];
      if (!key) return;
      const a = document.createElement('a');
      a.download = `HKN-ScanTN_QR_MaDe_${key.code}.png`;
      a.href = $('keyQrCanvas').toDataURL('image/png');
      a.click();
    });

    $('fileQrKeyInput').addEventListener('change', (e) => {
      const file = e.target.files[0]; e.target.value = '';
      if (!file) return;
      if (typeof window.jsQR === 'undefined') { toast('Cần mạng lần đầu để tải bộ đọc mã QR.'); return; }
      const img = new Image(), url = URL.createObjectURL(file);
      img.onload = () => {
        URL.revokeObjectURL(url);
        let found = null;
        for (const sc of [1, 0.5, 1.5]) {
          const w = Math.min(1800, Math.max(200, Math.round(img.width * sc)));
          const h = Math.min(1800, Math.max(200, Math.round(img.height * sc)));
          const c = document.createElement('canvas'); c.width = w; c.height = h;
          const ctx = c.getContext('2d', { willReadFrequently: true });
          ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, w, h); ctx.drawImage(img, 0, 0, w, h);
          const id = ctx.getImageData(0, 0, w, h);
          found = window.jsQR(id.data, w, h, { inversionAttempts: 'attemptBoth' });
          if (found && found.data) break;
        }
        if (!found || !found.data) { toast('Không đọc được mã QR trong ảnh này!'); return; }
        handleDecodedQrString(found.data, file.name);
      };
      img.src = url;
    });

    $('btnScanQrCam').addEventListener('click', startQrCameraScanner);
    $('btnCloseQrCam').addEventListener('click', stopQrCameraScanner);
    $('btnStopQrCam').addEventListener('click', stopQrCameraScanner);

    $('fileAnswerSoftInput').addEventListener('change', async (e) => {
      const file = e.target.files[0]; e.target.value = '';
      if (!file) return;
      const ex = getActiveExam(), curKey = ex && ex.keys[activeKeyIndex];
      try {
        toast(`Đang phân tích ${file.name}...`);
        const res = await window.HKNImporters.importAnswerFile(file, curKey ? curKey.code : '');
        if (!res.keys || !res.keys.length) {
          alert(`Không tìm thấy bảng đáp án trong "${file.name}". Hãy kiểm tra mẫu bảng ở mục "Mẫu file Excel".`);
          return;
        }
        const info = `<div class="alert alert-success">✅ Đã tự động dò được <b>${res.keys.length} mã đề</b> từ tệp <b>${escHtml(file.name)}</b>:</div>`;
        openImportConfirmModal(`Xác nhận đáp án từ ${file.name}`, res.keys, info);
      } catch (err) { alert('Lỗi đọc file: ' + (err.message || err)); }
    });

    $('btnCloseImportModal').addEventListener('click', closeImportModal);
    $('btnCancelImportModal').addEventListener('click', closeImportModal);
    $('btnConfirmImportModal').addEventListener('click', commitPendingImports);
  }

  // ==========================================
  // 2B. QUÉT & CHẤM PHIẾU (LINH HOẠT + ƯU TIÊN Ô ĐẬM NHẤT + LỊCH SỬ)
  // ==========================================
  function updateFlatViewButton() {
    const btn = $('btnToggleFlatView');
    if (!btn) return;
    btn.disabled = !hasLoadedImage;
    if (scanViewMode === 'flat') {
      btn.textContent = '📐 Đang xem ảnh đã nắn phẳng (Bấm kéo 4 góc)';
      btn.classList.add('btn-toggle-active');
    } else {
      btn.textContent = '📐 Xem ảnh đã nắn phẳng 4 góc';
      btn.classList.remove('btn-toggle-active');
    }
  }

  function resetScannerState() {
    currentScanToken++;
    hasLoadedImage = false; corners = null; lastAnalysis = null;
    scanViewMode = 'flat';
    currentLoadedFilename = '';
    currentStudentAns = { p1: [], p2: [], p3: [] };
    batchFiles = []; batchCache = []; batchIndex = 0;
    prefetchGeneration++; prefetchInProgress.clear();
    $('batchBar').classList.remove('show');
    $('scanCanvas').style.display = 'none';
    $('stagePlaceholder').style.display = 'block';
    $('btnRegrade').disabled = true; $('btnResetCorners').disabled = true;
    $('btnRotateImg').disabled = true; $('btnSaveResult').disabled = true;
    if ($('btnOpenAdvResult')) $('btnOpenAdvResult').disabled = true;
    if ($('btnAiReadHeader')) $('btnAiReadHeader').disabled = true;
    updateFlatViewButton();
    $('omrDetectStrip').innerHTML = '';
    $('scanCodeWarning').style.display = 'none'; $('scanReviewWarning').style.display = 'none';
    $('resScore').textContent = '--';
    $('resP1Info').textContent = '0/0 (0đ)'; $('resP2Info').textContent = '0đ'; $('resP3Info').textContent = '0đ';
    $('scanReviewWrap').innerHTML = '';
    $('scanManualCode').value = '';
    $('scanStudentId').value = '';
    $('scanStudentName').value = '';
    if ($('scanStudentClass')) $('scanStudentClass').value = '';
    if ($('scanHeaderStripBox')) $('scanHeaderStripBox').classList.remove('show');
    if ($('scanHeaderStripImg')) $('scanHeaderStripImg').removeAttribute('src');
    if ($('headerOcrBadge')) { $('headerOcrBadge').textContent = 'Đang chờ quét...'; $('headerOcrBadge').className = 'header-ocr-badge'; }
  }

  function setHeaderStripPreview(dataUrl, badgeText = '', badgeState = '') {
    const box = $('scanHeaderStripBox');
    const img = $('scanHeaderStripImg');
    const badge = $('headerOcrBadge');
    if (!box || !img) return;
    if (dataUrl) {
      img.src = dataUrl;
      box.classList.add('show');
    } else {
      box.classList.remove('show');
    }
    if (badge && badgeText) {
      badge.textContent = badgeText;
      badge.className = 'header-ocr-badge' + (badgeState ? ' ' + badgeState : '');
    }
  }

  function setAiCopyInputsState(mode) {
    const idEl = $('scanStudentId'), nameEl = $('scanStudentName');
    if (!idEl || !nameEl) return;
    idEl.classList.remove('ai-copying', 'ai-copied-ok');
    nameEl.classList.remove('ai-copying', 'ai-copied-ok');
    if (mode === 'copying') {
      idEl.classList.add('ai-copying');
      nameEl.classList.add('ai-copying');
      idEl.placeholder = '⏳ AI đang tự sao chép Mã SV...';
      nameEl.placeholder = '⏳ AI đang tự sao chép Họ và tên...';
    } else {
      idEl.placeholder = 'Tự đọc từ phiếu gốc';
      nameEl.placeholder = 'Tự đọc từ phiếu gốc';
      if (mode === 'copied') {
        void idEl.offsetWidth;
        if (idEl.value.trim()) idEl.classList.add('ai-copied-ok');
        if (nameEl.value.trim()) nameEl.classList.add('ai-copied-ok');
      }
    }
  }

  // ĐỌC TRƯỚC SONG SONG TRONG NỀN (BACKGROUND PREFETCH N+1, N+2) — KHÔNG LAG KHI BẤM TỜ TIẾP!
  async function decodeItemToOffscreenCanvas(item) {
    if (!item) return null;
    if (item.isCanvasItem && item.canvas) {
      return cloneCanvasSnapshot(item.canvas);
    }
    if (window.HKNPdf && window.HKNPdf.isPdfFile(item)) {
      const { canvas } = await window.HKNPdf.renderPdfFirstPage(item, 1800);
      return canvas;
    }
    const maxDim = isMobileDevice() ? 1680 : 1800;
    try {
      if (typeof createImageBitmap === 'function') {
        const bmp = await createImageBitmap(item, { imageOrientation: 'from-image' });
        if (bmp && bmp.width > 0 && bmp.height > 0) {
          const sc = Math.min(1, maxDim / Math.max(bmp.width, bmp.height));
          const c = document.createElement('canvas');
          c.width = Math.max(1, Math.round(bmp.width * sc));
          c.height = Math.max(1, Math.round(bmp.height * sc));
          const ctx = c.getContext('2d', { willReadFrequently: true });
          ctx.fillStyle = '#ffffff'; ctx.fillRect(0, 0, c.width, c.height);
          ctx.drawImage(bmp, 0, 0, c.width, c.height);
          if (bmp.close) bmp.close();
          return c;
        }
        if (bmp && bmp.close) bmp.close();
      }
    } catch (_) {}
    return await new Promise((resolve) => {
      const img = new Image(), url = URL.createObjectURL(item);
      img.onload = () => {
        URL.revokeObjectURL(url);
        const sc = Math.min(1, maxDim / Math.max(img.naturalWidth || img.width, img.naturalHeight || img.height));
        const c = document.createElement('canvas');
        c.width = Math.max(1, Math.round((img.naturalWidth || img.width) * sc));
        c.height = Math.max(1, Math.round((img.naturalHeight || img.height) * sc));
        const ctx = c.getContext('2d', { willReadFrequently: true });
        ctx.fillStyle = '#ffffff'; ctx.fillRect(0, 0, c.width, c.height);
        ctx.drawImage(img, 0, 0, c.width, c.height);
        resolve(c);
      };
      img.onerror = () => { URL.revokeObjectURL(url); resolve(null); };
      img.src = url;
    });
  }

  async function prefetchBatchItemInBackground(targetIdx, gen) {
    if (gen !== prefetchGeneration) return;
    if (targetIdx < 0 || targetIdx >= batchFiles.length) return;
    if (batchCache[targetIdx] || prefetchInProgress.has(targetIdx)) return;
    const ex = getActiveExam();
    if (!ex) return;

    prefetchInProgress.add(targetIdx);
    try {
      const item = batchFiles[targetIdx];
      const offCanvas = await decodeItemToOffscreenCanvas(item);
      if (!offCanvas || gen !== prefetchGeneration || batchCache[targetIdx]) return;

      const tpl = window.HKNTemplates.getTemplateById(state, ex.templateId);
      const det = window.HKNOMR.autoOrientAndDetectCorners(offCanvas, tpl, ex.structure);
      const cMethod = det.method;
      const cPts = det.corners;
      const viewMode = (cMethod === '4-corners' || cMethod === '3-corners-flex' || cMethod === 'paper-flex') ? 'flat' : 'orig';

      const analysis = window.HKNOMR.analyzeSheet(
        offCanvas, offCanvas.width, offCanvas.height, cPts, tpl,
        ex.structure, ex.codeDigits, state.threshold, state.aiTeacherMode !== false
      );
      if (gen !== prefetchGeneration || batchCache[targetIdx]) return;

      const activeCl = getClassById(ex.classId);
      let stuId = '', stuName = '', stuClass = activeCl ? activeCl.name : '';
      let examCode = $('scanExamCode').value || (ex.keys[0] ? ex.keys[0].code : '');
      let manualCode = '', codeWarnText = '', lockSave = !ex.keys.length;

      if (analysis.detectedExamCode) {
        const matchedKey = findKeyByCode(ex, analysis.detectedExamCode);
        if (matchedKey) { examCode = matchedKey.code; manualCode = matchedKey.code; }
        else if (analysis.codeComplete) {
          manualCode = analysis.detectedExamCode;
          if (ex.keys.length) {
            codeWarnText = `⚠️ Phiếu tô Mã đề "${analysis.detectedExamCode}" chưa có trong danh sách đáp án! Hãy nạp đáp án Mã đề ${analysis.detectedExamCode} hoặc chọn/gõ lại mã đề đúng.`;
            lockSave = true;
          }
        }
      }

      if (analysis.sbdGridVerified && analysis.detectedSbd) {
        stuId = analysis.detectedSbd;
        const st = lookupStudentInExam(ex, stuId);
        if (st) stuName = st.name;
      }

      let headerPreviewUrl = '', headerBadgeText = '⚡ Đã nạp sẵn trong nền', headerBadgeClass = 'header-ocr-badge';
      if (window.HKNAiOcr && state.autoAiOcr !== false && (!stuName || !stuId)) {
        const aiRes = await window.HKNAiOcr.scanHeaderInfoWithAI({
          sourceCanvas: offCanvas,
          corners: cPts,
          state,
          activeClassId: ex.classId,
          filename: item.name || '',
          omrSbd: stuId,
          omrCode: analysis.detectedExamCode || '',
          sheetMode: ex.sheetMode === 'cut' ? 'cut' : 'full',
          priority: false
        });
        if (gen !== prefetchGeneration || batchCache[targetIdx]) return;
        if (aiRes) {
          headerPreviewUrl = aiRes.headerPreviewDataUrl || '';
          if (aiRes.studentId) stuId = aiRes.studentId;
          if (aiRes.studentName) stuName = aiRes.studentName;
          if (aiRes.className) stuClass = aiRes.className;

          const handCode = aiRes.handwrittenCode || aiRes.examCode || '';
          if (handCode && (!analysis.detectedExamCode || !findKeyByCode(ex, analysis.detectedExamCode))) {
            const hm = findKeyByCode(ex, handCode);
            if (hm) { examCode = hm.code; manualCode = hm.code; codeWarnText = ''; lockSave = false; }
          }

          if (stuName && stuId) {
            const basis = aiRes.matchedBy === 'SBD-Suffix' || aiRes.matchedBy === 'SBD-Exact'
              ? `Khớp SBD ${aiRes.rawReadId || stuId}`
              : (aiRes.idAutoFilledFromRoster ? 'Khớp Họ tên -> Tự lấy Mã SV' : 'Khớp đầu phiếu');
            headerBadgeText = `✓ ${basis}: ${stuName} (${stuId})`;
            headerBadgeClass = 'header-ocr-badge ok';
          } else if (aiRes.rejectedGibberish) {
            headerBadgeText = '⚠ Nét viết tay khó đọc — Gắn Gemini Key trong Cài đặt để đọc chính xác 99%';
            headerBadgeClass = 'header-ocr-badge warn';
          } else {
            headerBadgeText = '⚠ Chưa đọc được chữ viết tay — Kiểm tra Gemini Key trong Cài đặt';
            headerBadgeClass = 'header-ocr-badge warn';
          }
        }
      } else if (window.HKNAiOcr && window.HKNAiOcr.prepareTopHeaderCanvases) {
        const pv = window.HKNAiOcr.prepareTopHeaderCanvases(offCanvas, cPts);
        if (pv) headerPreviewUrl = pv.headerPreviewDataUrl || '';
      }

      const tiltTxt = Math.abs(analysis.tiltDeg || 0) >= 0.6 ? ` (tự nắn ${analysis.tiltDeg}°)` : '';
      const methodPill = cMethod === '4-corners'
        ? `<span class="detect-pill ok">✓ Đúng 4 góc đen${tiltTxt}</span>`
        : `<span class="detect-pill ok">✓ Linh hoạt góc${tiltTxt}</span>`;
      const modePill = ex.sheetMode === 'cut' ? '<span class="detect-pill warn">✂ Chế độ Cắt phách</span>' : '<span class="detect-pill ok">📄 Phiếu đầy đủ</span>';
      const aiPill = analysis.aiAutoAdapted
        ? `<span class="detect-pill ok">🧠 AI tự chỉnh X/Y (${escHtml(analysis.aiMatchedName)})</span>`
        : `<span class="detect-pill ok">🎯 Khớp tâm (${analysis.fitScore}%)</span>`;
      const codePill = examCode ? `<span class="detect-pill ok">Mã đề: ${escHtml(examCode)}</span>` : '<span class="detect-pill warn">Mã đề: Chọn tay</span>';

      if (gen === prefetchGeneration && !batchCache[targetIdx]) {
        batchCache[targetIdx] = {
          sourceClone: offCanvas,
          corners: cPts ? cPts.map((p) => ({ x: p.x, y: p.y })) : null,
          cornerMethod: cMethod,
          scanViewMode: viewMode,
          lastAnalysis: analysis,
          currentStudentAns: {
            p1: [...analysis.p1],
            p2: analysis.p2.map((q) => [...q]),
            p3: [...analysis.p3]
          },
          studentId: stuId,
          studentName: stuName,
          studentClass: stuClass,
          examCode,
          manualCode,
          filename: item.name || '',
          omrStripHtml: methodPill + modePill + aiPill + codePill,
          codeWarnText,
          lockSave,
          headerPreviewUrl,
          headerBadgeText,
          headerBadgeClass,
          ocrDone: true,
          prefetched: true,
          savedToHistory: false
        };
      }
    } catch (_) {
      // Bỏ qua lỗi đọc trước ngầm; khi người dùng mở tờ đó sẽ nạp bình thường
    } finally {
      prefetchInProgress.delete(targetIdx);
    }
  }

  function scheduleBackgroundPrefetch(curIdx) {
    if (batchFiles.length <= 1 || isMobileDevice()) return;
    const gen = prefetchGeneration;
    // Trì hoãn nhẹ 250ms để ưu tiên tuyệt đối luồng hiện tờ hiện tại mượt 60fps
    setTimeout(() => {
      if (gen !== prefetchGeneration) return;
      [curIdx + 1, curIdx + 2].forEach((idx) => {
        if (idx < batchFiles.length && !batchCache[idx] && !prefetchInProgress.has(idx)) {
          prefetchBatchItemInBackground(idx, gen);
        }
      });
    }, 250);
  }

  function safeDrawSourceFallback(canvasEl) {
    if (!canvasEl || !sourceCanvas || !sourceCanvas.width || !sourceCanvas.height) return;
    if (canvasEl.width !== sourceCanvas.width || canvasEl.height !== sourceCanvas.height) {
      canvasEl.width = sourceCanvas.width;
      canvasEl.height = sourceCanvas.height;
    }
    const ctx = canvasEl.getContext('2d');
    if (!ctx) return;
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, canvasEl.width, canvasEl.height);
    ctx.drawImage(sourceCanvas, 0, 0);
  }

  function cloneCanvasSnapshot(src) {
    const c = document.createElement('canvas');
    c.width = src.width; c.height = src.height;
    if (c.width > 0 && c.height > 0) c.getContext('2d').drawImage(src, 0, 0);
    return c;
  }

  // BẢO LƯU TRẠNG THÁI CHẤM & NẮN THẲNG CHO TỪNG TỜ TRONG HÀNG ĐỢI (Nội dung 3)
  function saveBatchSnapshot(idx = batchIndex, markSaved = false, ocrFinished = null) {
    if (!batchFiles.length || idx < 0 || idx >= batchFiles.length || !hasLoadedImage || !sourceCanvas.width) return;
    const prev = batchCache[idx];
    batchCache[idx] = {
      sourceClone: cloneCanvasSnapshot(sourceCanvas),
      corners: corners ? corners.map((p) => ({ x: p.x, y: p.y })) : null,
      cornerMethod,
      scanViewMode,
      lastAnalysis,
      currentStudentAns: JSON.parse(JSON.stringify(currentStudentAns)),
      studentId: $('scanStudentId').value.trim(),
      studentName: $('scanStudentName').value.trim(),
      studentClass: $('scanStudentClass') ? $('scanStudentClass').value.trim() : '',
      examCode: $('scanExamCode').value,
      manualCode: $('scanManualCode').value.trim(),
      filename: currentLoadedFilename,
      omrStripHtml: $('omrDetectStrip').innerHTML,
      codeWarnText: $('scanCodeWarning').style.display !== 'none' ? $('scanCodeWarning').textContent : '',
      lockSave: $('btnSaveResult').disabled,
      headerPreviewUrl: ($('scanHeaderStripImg') && $('scanHeaderStripBox') && $('scanHeaderStripBox').classList.contains('show')) ? $('scanHeaderStripImg').src : '',
      headerBadgeText: $('headerOcrBadge') ? $('headerOcrBadge').textContent : '',
      headerBadgeClass: $('headerOcrBadge') ? $('headerOcrBadge').className : 'header-ocr-badge',
      ocrDone: ocrFinished !== null ? Boolean(ocrFinished) : Boolean(prev && prev.ocrDone),
      savedToHistory: markSaved || Boolean(prev && prev.savedToHistory)
    };
  }

  function restoreBatchSnapshot(idx) {
    const snap = batchCache[idx];
    if (!snap || !snap.sourceClone || !snap.sourceClone.width) return false;
    stopCamera();
    currentScanToken++;

    sourceCanvas.width = snap.sourceClone.width;
    sourceCanvas.height = snap.sourceClone.height;
    sourceCanvas.getContext('2d').drawImage(snap.sourceClone, 0, 0);

    const scanCanvas = $('scanCanvas');
    scanCanvas.style.display = 'block';
    safeDrawSourceFallback(scanCanvas);
    $('cameraVideo').style.display = 'none';
    $('camOverlayCanvas').style.display = 'none';
    $('camLiveBadge').style.display = 'none';
    $('camGuideOverlay').classList.remove('show');
    $('stagePlaceholder').style.display = 'none';

    hasLoadedImage = true;
    corners = snap.corners ? snap.corners.map((p) => ({ x: p.x, y: p.y })) : null;
    cornerMethod = snap.cornerMethod || '4-corners';
    scanViewMode = snap.scanViewMode || 'flat';
    lastAnalysis = snap.lastAnalysis || null;
    currentStudentAns = JSON.parse(JSON.stringify(snap.currentStudentAns || { p1: [], p2: [], p3: [] }));
    currentLoadedFilename = snap.filename || (batchFiles[idx] ? batchFiles[idx].name : '');

    $('btnRegrade').disabled = false; $('btnResetCorners').disabled = false; $('btnRotateImg').disabled = false;
    if ($('btnOpenAdvResult')) $('btnOpenAdvResult').disabled = false;
    if ($('btnAiReadHeader')) $('btnAiReadHeader').disabled = false;

    if (snap.examCode && Array.from($('scanExamCode').options).some((o) => o.value === snap.examCode)) {
      $('scanExamCode').value = snap.examCode;
    }
    $('scanManualCode').value = snap.manualCode || '';
    $('scanStudentId').value = snap.studentId || '';
    $('scanStudentName').value = snap.studentName || '';
    if ($('scanStudentClass')) $('scanStudentClass').value = snap.studentClass || '';
    if (snap.headerPreviewUrl) {
      setHeaderStripPreview(snap.headerPreviewUrl, snap.headerBadgeText || '✓ Đã khôi phục', '');
      if ($('headerOcrBadge') && snap.headerBadgeClass) $('headerOcrBadge').className = snap.headerBadgeClass;
    } else if ($('scanHeaderStripBox')) {
      $('scanHeaderStripBox').classList.remove('show');
    }
    $('omrDetectStrip').innerHTML = snap.omrStripHtml || '';

    const warnEl = $('scanCodeWarning');
    if (snap.codeWarnText) { warnEl.style.display = 'flex'; warnEl.textContent = snap.codeWarnText; }
    else warnEl.style.display = 'none';

    setAiCopyInputsState('idle');
    updateFlatViewButton();
    recomputeAndRenderGrade(Boolean(snap.lockSave));
    updateBatchBar();
    if (!snap.ocrDone && state.autoAiOcr !== false && (!$('scanStudentName').value.trim() || !$('scanStudentId').value.trim())) {
      triggerAutoAiHeaderOcr(currentScanToken);
    }
    return true;
  }

  function loadImageIntoScanner(imgSource, opts = {}) {
    const rawW = imgSource.naturalWidth || imgSource.videoWidth || imgSource.width;
    const rawH = imgSource.naturalHeight || imgSource.videoHeight || imgSource.height;
    if (!rawW || !rawH) {
      toast('Không đọc được kích thước ảnh phiếu — vui lòng chọn lại tệp PNG/JPG/PDF hợp lệ.');
      return;
    }

    // Tăng token phiên quét để hủy mọi luồng AI OCR cũ của phiếu trước (tránh ghi đè tên học viên cũ!)
    const scanToken = ++currentScanToken;
    const ex = getActiveExam();
    const tpl = window.HKNTemplates.getTemplateById(state, ex ? ex.templateId : 'tpl_bgd4');
    const maxDim = isMobileDevice() ? 1680 : 1800;
    const sc = Math.min(1, maxDim / Math.max(rawW, rawH));

    sourceCanvas.width = Math.max(1, Math.round(rawW * sc));
    sourceCanvas.height = Math.max(1, Math.round(rawH * sc));
    const sctx = sourceCanvas.getContext('2d', { willReadFrequently: true });
    sctx.fillStyle = '#ffffff';
    sctx.fillRect(0, 0, sourceCanvas.width, sourceCanvas.height);
    sctx.drawImage(imgSource, 0, 0, sourceCanvas.width, sourceCanvas.height);

    // Xóa sạch thông tin học viên phiếu trước ngay lập tức để không bao giờ dính tên người cũ!
    $('scanStudentId').value = '';
    $('scanStudentName').value = '';
    const activeCl = ex ? getClassById(ex.classId) : null;
    if ($('scanStudentClass')) $('scanStudentClass').value = activeCl ? activeCl.name : '';

    const scanCanvas = $('scanCanvas');
    scanCanvas.style.display = 'block';
    safeDrawSourceFallback(scanCanvas);

    $('cameraVideo').style.display = 'none';
    $('camOverlayCanvas').style.display = 'none';
    $('camLiveBadge').style.display = 'none';
    $('camGuideOverlay').classList.remove('show');
    $('stagePlaceholder').style.display = 'none';

    hasLoadedImage = true;
    if (opts.filename !== undefined) currentLoadedFilename = opts.filename;
    $('btnRegrade').disabled = false; $('btnResetCorners').disabled = false; $('btnRotateImg').disabled = false;
    if ($('btnOpenAdvResult')) $('btnOpenAdvResult').disabled = false;
    if ($('btnAiReadHeader')) $('btnAiReadHeader').disabled = false;

    try {
      // NỘI DUNG 1: Tự động xoay thẳng đứng (nghiêng phải/trái/ngược 180°), khóa đúng 4 góc đen lớn & kiểm chứng đa giả thuyết!
      const det = window.HKNOMR.autoOrientAndDetectCorners(sourceCanvas, tpl, ex ? ex.structure : null);
      corners = det.corners; cornerMethod = det.method;
      // Luôn tự động nắn phẳng phối cảnh 4 góc ngay lập tức — giáo viên không phải nhấn nút hay kéo tay!
      scanViewMode = (det.method === '4-corners' || det.method === '3-corners-flex' || det.method === 'paper-flex') ? 'flat' : 'orig';
      if (det.autoRotatedDeg) safeDrawSourceFallback(scanCanvas);
    } catch (err) {
      console.warn('[HKN-ScanTN] Lỗi dò góc, fallback khung mặc định:', err);
      const defRel = (tpl && tpl.defaultRelCorners) || [{ x: 0.05, y: 0.05 }, { x: 0.95, y: 0.05 }, { x: 0.95, y: 0.95 }, { x: 0.05, y: 0.95 }];
      corners = defRel.map((p) => ({ x: p.x * sourceCanvas.width, y: p.y * sourceCanvas.height }));
      cornerMethod = 'manual-adjust';
      scanViewMode = 'orig';
    }
    if (window.HKNAiOcr && window.HKNAiOcr.prepareTopHeaderCanvases) {
      try {
        const pv = window.HKNAiOcr.prepareTopHeaderCanvases(sourceCanvas, corners);
        if (pv && pv.headerPreviewDataUrl) {
          setHeaderStripPreview(pv.headerPreviewDataUrl, '🧠 Đang tách mực & sao chép Họ tên / Mã SV...', '');
        }
      } catch (_) {}
    }
    updateFlatViewButton();
    runOMRGrading(true, Boolean(opts.openAdvPopup), scanToken);
    const alreadyFilled = Boolean($('scanStudentName').value.trim() && $('scanStudentId').value.trim());
    if (batchFiles.length) { saveBatchSnapshot(batchIndex, false, alreadyFilled); scheduleBackgroundPrefetch(batchIndex); }
  }

  function rotateSourceImage90() {
    if (!hasLoadedImage) return;
    const scanToken = ++currentScanToken;
    const ex = getActiveExam(), tpl = window.HKNTemplates.getTemplateById(state, ex ? ex.templateId : 'tpl_bgd4');
    const tmp = document.createElement('canvas');
    tmp.width = sourceCanvas.height; tmp.height = sourceCanvas.width;
    const tctx = tmp.getContext('2d');
    tctx.translate(tmp.width / 2, tmp.height / 2);
    tctx.rotate(Math.PI / 2);
    tctx.drawImage(sourceCanvas, -sourceCanvas.width / 2, -sourceCanvas.height / 2);

    sourceCanvas.width = tmp.width; sourceCanvas.height = tmp.height;
    sourceCanvas.getContext('2d').drawImage(tmp, 0, 0);
    tmp.width = 0; tmp.height = 0;
    safeDrawSourceFallback($('scanCanvas'));

    try {
      const id = sourceCanvas.getContext('2d', { willReadFrequently: true }).getImageData(0, 0, sourceCanvas.width, sourceCanvas.height);
      const det = window.HKNOMR.detectCornerMarkers(id, sourceCanvas.width, sourceCanvas.height, tpl);
      corners = det.corners; cornerMethod = det.method;
      scanViewMode = (det.method === '4-corners' || det.method === '3-corners-flex') ? 'flat' : 'orig';
    } catch (_) {
      scanViewMode = 'orig';
    }
    updateFlatViewButton();
    runOMRGrading(true, false, scanToken);
    if (batchFiles.length) saveBatchSnapshot(batchIndex, false);
    toast('Đã xoay ảnh 90°, nắn phẳng 4 góc và quét lại!');
  }

  function formatScoreDisplay(val) {
    const n = Number(val || 0);
    return Number.isInteger(n) ? String(n) : n.toFixed(2).replace(/0$/, '');
  }

  function refreshAdvResultModalContent() {
    const advCanvas = $('advResultCanvas');
    const emptyBox = $('advResultEmpty');

    if (!hasLoadedImage || !sourceCanvas.width || !sourceCanvas.height) {
      if (advCanvas) advCanvas.style.display = 'none';
      if (emptyBox) emptyBox.style.display = 'block';
      return;
    }

    if (advCanvas) advCanvas.style.display = 'block';
    if (emptyBox) emptyBox.style.display = 'none';

    const ex = getActiveExam();
    const key = ex ? findKeyByCode(ex, $('scanExamCode').value) : null;
    const isCutMode = Boolean(ex && ex.sheetMode === 'cut');
    const sbd = $('scanStudentId').value.trim();
    const stuName = $('scanStudentName').value.trim();
    const clsName = ($('scanStudentClass') ? $('scanStudentClass').value.trim() : '') || (ex && getClassById(ex.classId) ? getClassById(ex.classId).name : '');

    const aiStillRunning = Boolean(activeAiOcrPromise && activeAiOcrToken === currentScanToken);
    const sbdEl = $('advResSbd'), nameEl = $('advResNameClass');
    sbdEl.classList.toggle('adv-res-sync-wait', !sbd && aiStillRunning);
    nameEl.classList.toggle('adv-res-sync-wait', !stuName && aiStillRunning);
    sbdEl.textContent = sbd || (aiStillRunning ? '⏳ Đang đọc từ phiếu...' : (isCutMode ? '(Chưa có mã phách)' : '(Chưa nhận SBD)'));
    nameEl.textContent = (stuName || (aiStillRunning ? '⏳ Đang đọc họ tên...' : '(Chưa nhận tên)')) + (clsName ? ` · ${clsName}` : '');

    const totalEl = $('advResTotal');
    const pills = [];
    let g = null;

    if (ex && key) {
      ensureKeyLength(key, ex.structure);
      g = window.HKNStorage.gradeSubmission(ex.structure, key, currentStudentAns);
      $('advResCode').textContent = key.code;

      totalEl.textContent = formatScoreDisplay(g.totalScore);
      totalEl.classList.toggle('pass', g.totalScore >= 5);
      totalEl.classList.toggle('low', g.totalScore < 5);

      $('advResP1Row').style.display = ex.structure.p1Count > 0 ? 'flex' : 'none';
      $('advResP1Count').textContent = `${g.p1Correct}/${g.p1Total}`;
      $('advResP1Score').textContent = formatScoreDisplay(g.p1Score);
      $('advResP1Score').classList.toggle('pass', g.p1Score >= (ex.structure.p1Points * 0.5));
      $('advResP1Score').classList.toggle('low', g.p1Score < (ex.structure.p1Points * 0.5));

      $('advResP2Row').style.display = ex.structure.p2Count > 0 ? 'flex' : 'none';
      $('advResP2Count').textContent = `${g.p2SubCorrect}/${g.p2Total * 4} ý`;
      $('advResP2Score').textContent = formatScoreDisplay(g.p2Score);
      $('advResP2Score').classList.toggle('pass', g.p2Score > 0);
      $('advResP2Score').classList.toggle('low', g.p2Score === 0);

      $('advResP3Row').style.display = ex.structure.p3Count > 0 ? 'flex' : 'none';
      $('advResP3Count').textContent = `${g.p3Correct}/${g.p3Total}`;
      $('advResP3Score').textContent = formatScoreDisplay(g.p3Score);
      $('advResP3Score').classList.toggle('pass', g.p3Score > 0);
      $('advResP3Score').classList.toggle('low', g.p3Score === 0);

      $('btnAdvResSave').disabled = $('btnSaveResult').disabled;
      $('btnAdvResSaveAndNext').disabled = $('btnSaveResult').disabled;
    } else {
      const detCode = (lastAnalysis && lastAnalysis.detectedExamCode) ? `${lastAnalysis.detectedExamCode} (Chưa có đáp án)` : '(Chưa nạp đáp án)';
      $('advResCode').textContent = detCode;
      totalEl.textContent = '--';
      totalEl.classList.remove('pass', 'low');
      $('advResP1Row').style.display = (ex && ex.structure.p1Count > 0) ? 'flex' : 'none';
      $('advResP1Count').textContent = ex ? `0/${ex.structure.p1Count}` : '0/0';
      $('advResP1Score').textContent = '--';
      $('advResP2Row').style.display = 'none';
      $('advResP3Row').style.display = 'none';
      $('btnAdvResSave').disabled = true;
      $('btnAdvResSaveAndNext').disabled = true;
      pills.push(`<span class="detect-pill warn">⚠ Chưa có mã đề đáp án — Hãy vào tab "Đáp án &amp; Mã đề" để nạp trước khi chấm điểm</span>`);
    }

    pills.push(`<span class="detect-pill ok">${isCutMode ? '✂ Chế độ Cắt phách' : '📄 Phiếu đầy đủ'}</span>`);
    if (lastAnalysis && lastAnalysis.aiAutoAdapted) {
      pills.push(`<span class="detect-pill ok">🧠 AI tự căn X/Y: ${escHtml(lastAnalysis.aiMatchedName)}</span>`);
    } else if (lastAnalysis) {
      pills.push(`<span class="detect-pill ok">🎯 Khớp tâm (${lastAnalysis.fitScore || 0}%)</span>`);
    }
    if ($('scanCodeWarning').style.display !== 'none' && ex && ex.keys.length) {
      pills.push(`<span class="detect-pill err">⚠ Kiểm tra lại Mã đề</span>`);
    }
    $('advResMetaStrip').innerHTML = pills.join('');

    try {
      const viewMode = (lastAnalysis && lastAnalysis.rectCanvas) ? 'flat' : 'orig';
      window.HKNOMR.drawOverlay(advCanvas.getContext('2d'), sourceCanvas, corners, lastAnalysis, currentStudentAns, key || null, g, false, viewMode, true);
    } catch (err) {
      console.warn('[HKN-ScanTN] drawOverlay lỗi, fallback vẽ ảnh gốc:', err);
      safeDrawSourceFallback(advCanvas);
    }
  }

  function openAdvResultModal() {
    if (!hasLoadedImage) {
      toast('Chưa có ảnh phiếu để xem. Hãy chọn Ảnh / PDF hoặc mở Camera trước!');
      return;
    }
    refreshAdvResultModalContent();
    $('advResultModal').classList.add('open');
  }

  function closeAdvResultModal() {
    $('advResultModal').classList.remove('open');
  }

  function triggerAutoAiHeaderOcr(scanToken = currentScanToken) {
    activeAiOcrToken = scanToken;
    const p = runAiHeaderOcr(true, scanToken).finally(() => {
      if (activeAiOcrToken === scanToken) activeAiOcrPromise = null;
    });
    activeAiOcrPromise = p;
    return p;
  }

  async function ensureAiOcrReadyBeforeSave(maxWaitMs = 4500) {
    if (!activeAiOcrPromise || activeAiOcrToken !== currentScanToken) return;
    if ($('scanStudentName').value.trim() && $('scanStudentId').value.trim()) return;
    toast('⏳ Đang chờ AI hoàn tất sao chép Họ tên & Mã SV rồi lưu...');
    try {
      await Promise.race([
        activeAiOcrPromise,
        new Promise((r) => setTimeout(r, maxWaitMs))
      ]);
    } catch (_) {}
  }

  async function runAiHeaderOcr(silent = false, expectedToken = currentScanToken) {
    if (!hasLoadedImage || !window.HKNAiOcr) return;
    const ex = getActiveExam();
    if (!ex) return;
    const cl = getClassById(ex.classId);
    if ($('scanStudentClass') && !$('scanStudentClass').value.trim() && cl) {
      $('scanStudentClass').value = cl.name;
    }
    setAiCopyInputsState('copying');
    if ($('headerOcrBadge')) {
      $('headerOcrBadge').textContent = '⏳ AI đang tự động sao chép Họ tên & Mã SV...';
      $('headerOcrBadge').className = 'header-ocr-badge';
    }
    try {
      const validOmrSbd = (lastAnalysis && lastAnalysis.sbdGridVerified && lastAnalysis.detectedSbd) ? lastAnalysis.detectedSbd : '';
      const res = await window.HKNAiOcr.scanHeaderInfoWithAI({
        sourceCanvas,
        corners,
        state,
        activeClassId: ex.classId,
        filename: currentLoadedFilename,
        omrSbd: validOmrSbd,
        omrCode: lastAnalysis ? lastAnalysis.detectedExamCode : '',
        sheetMode: ex.sheetMode === 'cut' ? 'cut' : 'full',
        onStatus: (msg) => {
          if (expectedToken === currentScanToken && $('headerOcrBadge')) $('headerOcrBadge').textContent = msg;
          if (!silent && expectedToken === currentScanToken) toast(msg);
        }
      });
      if (!res || expectedToken !== currentScanToken) return;

      if (res.headerPreviewDataUrl) {
        setHeaderStripPreview(res.headerPreviewDataUrl);
      }

      // AI TỰ ĐỘNG SAO CHÉP thẳng Họ tên & Mã SV của chính tờ phiếu này vào đúng 2 ô đích (không cần giáo viên bấm nút!)
      let changed = false;
      if (res.studentId) {
        $('scanStudentId').value = res.studentId;
        changed = true;
      }
      if (res.studentName) {
        $('scanStudentName').value = res.studentName;
        changed = true;
      }
      if (res.className && $('scanStudentClass')) {
        $('scanStudentClass').value = res.className;
      }

      setAiCopyInputsState(changed ? 'copied' : 'idle');

      // Đối chiếu chéo Mã đề viết tay nếu OMR không đọc được hoặc đọc lệch mã chưa có trong danh sách đáp án
      const handCode = res.handwrittenCode || res.examCode || '';
      const curOmrCode = lastAnalysis ? lastAnalysis.detectedExamCode : '';
      const omrMatchedKey = curOmrCode ? findKeyByCode(ex, curOmrCode) : null;
      if (handCode && !omrMatchedKey) {
        const handMatched = findKeyByCode(ex, handCode);
        if (handMatched) {
          $('scanExamCode').value = handMatched.code;
          $('scanManualCode').value = handMatched.code;
          $('scanCodeWarning').style.display = 'none';
          recomputeAndRenderGrade(false);
        }
      }

      if ($('headerOcrBadge')) {
        const finalId = $('scanStudentId').value.trim();
        const finalName = $('scanStudentName').value.trim();
        if (finalName && finalId) {
          if (res.rosterVerified100) {
            $('headerOcrBadge').textContent = `✓ Trùng khớp 100% DS lớp: ${finalName} (${finalId})`;
            $('headerOcrBadge').className = 'header-ocr-badge ok';
          } else {
            $('headerOcrBadge').textContent = `⚠ Đọc từ phiếu gốc (chưa khớp 100% DS lớp): ${finalName} (${finalId})`;
            $('headerOcrBadge').className = 'header-ocr-badge warn';
          }
        } else if (finalName) {
          $('headerOcrBadge').textContent = `✓ AI đã sao chép tên: ${finalName} (Chưa có Mã SV trong DS lớp)`;
          $('headerOcrBadge').className = 'header-ocr-badge warn';
        } else if (finalId) {
          $('headerOcrBadge').textContent = `✓ AI đã sao chép Mã SV: ${finalId} (Chưa rõ tên)`;
          $('headerOcrBadge').className = 'header-ocr-badge warn';
        } else if (res.geminiError) {
          $('headerOcrBadge').textContent = `⚠ Lỗi Gemini Key (${res.geminiError}) — Vào Cài đặt bấm Kiểm tra Key`;
          $('headerOcrBadge').className = 'header-ocr-badge warn';
        } else if (res.rejectedGibberish) {
          $('headerOcrBadge').textContent = state.geminiApiKey
            ? '⚠ Chữ viết tay trên ảnh bị mờ/lệch — Bấm ↻ Đọc lại đầu phiếu hoặc chụp rõ hơn'
            : '⚠ Chưa gắn Gemini Key (bấm vào đây để mở Cài đặt dán Key đọc chữ viết tay)';
          $('headerOcrBadge').className = 'header-ocr-badge warn';
        } else {
          $('headerOcrBadge').textContent = state.geminiApiKey
            ? '⚠ Chưa rõ chữ viết tay trên đầu phiếu — Bấm ↻ Đọc lại đầu phiếu'
            : '⚠ Chưa gắn Gemini Key (bấm vào đây để mở Cài đặt dán Key đọc chữ viết tay)';
          $('headerOcrBadge').className = 'header-ocr-badge warn';
        }
      }

      if (batchFiles.length) saveBatchSnapshot(batchIndex, false, true);
      if ($('advResultModal').classList.contains('open')) refreshAdvResultModalContent();
      if (!silent) {
        toast(changed
          ? `✓ AI đã tự sao chép: ${$('scanStudentName').value || '(Trống)'} · Mã SV: ${$('scanStudentId').value || '(Trống)'}`
          : 'Nét chữ viết tay mờ — hãy gắn Gemini Vision Key miễn phí trong Cài đặt hoặc gõ vài chữ tên để tự khớp DS lớp!');
      }
    } catch (e) {
      if (expectedToken === currentScanToken) {
        setAiCopyInputsState('idle');
        if ($('headerOcrBadge')) {
          $('headerOcrBadge').textContent = '⚠ Lỗi đọc đầu phiếu — Nhập tên/Mã SV để tự khớp DS lớp';
          $('headerOcrBadge').className = 'header-ocr-badge warn';
        }
        if (!silent) toast('Không chạy được bộ AI tự sao chép: ' + (e.message || e));
      }
    }
  }

  function runOMRGrading(autoApplyHeader = false, openPopupAfter = false, scanToken = currentScanToken) {
    const ex = getActiveExam();
    const warnEl = $('scanCodeWarning');
    if (!hasLoadedImage || !sourceCanvas.width || !sourceCanvas.height) return;

    const hasKeys = Boolean(ex && ex.keys && ex.keys.length > 0);
    const isCutMode = Boolean(ex && ex.sheetMode === 'cut');
    const tpl = window.HKNTemplates.getTemplateById(state, ex ? ex.templateId : 'tpl_bgd4');

    let analysis = null;
    try {
      const dummyStructure = ex ? ex.structure : { p1Count: 40, p2Count: 0, p3Count: 0 };
      const codeDigits = ex ? ex.codeDigits : 4;
      analysis = window.HKNOMR.analyzeSheet(
        sourceCanvas, sourceCanvas.width, sourceCanvas.height, corners, tpl,
        dummyStructure, codeDigits, state.threshold, state.aiTeacherMode !== false
      );
    } catch (err) {
      console.warn('[HKN-ScanTN] analyzeSheet lỗi, hiển thị ảnh gốc an toàn:', err);
      analysis = null;
      scanViewMode = 'orig';
    }

    lastAnalysis = analysis;
    if (analysis) {
      currentStudentAns = {
        p1: [...analysis.p1],
        p2: analysis.p2.map((q) => [...q]),
        p3: [...analysis.p3]
      };
    } else {
      currentStudentAns = { p1: [], p2: [], p3: [] };
    }

    let codeMismatch = '';
    if (autoApplyHeader && analysis && analysis.detectedExamCode) {
      const matched = hasKeys ? findKeyByCode(ex, analysis.detectedExamCode) : null;
      if (matched) {
        $('scanExamCode').value = matched.code;
        $('scanManualCode').value = matched.code;
      } else if (analysis.codeComplete) {
        $('scanManualCode').value = analysis.detectedExamCode;
        if (hasKeys) {
          codeMismatch = `⚠️ Phiếu tô Mã đề "${analysis.detectedExamCode}" chưa có trong danh sách đáp án! Hãy nạp đáp án Mã đề ${analysis.detectedExamCode} hoặc chọn/gõ lại mã đề đúng.`;
        }
      }
    }

    const activeCl = ex ? getClassById(ex.classId) : null;
    if (autoApplyHeader) {
      if ($('scanStudentClass')) $('scanStudentClass').value = activeCl ? activeCl.name : '';
      if (analysis && analysis.detectedSbd) {
        $('scanStudentId').value = analysis.detectedSbd;
        const st = ex ? lookupStudentInExam(ex, analysis.detectedSbd) : null;
        $('scanStudentName').value = st ? st.name : '';
      } else {
        $('scanStudentId').value = '';
        $('scanStudentName').value = '';
      }
    }

    const tiltTxt = (analysis && Math.abs(analysis.tiltDeg || 0) >= 0.6) ? ` (tự nắn ${analysis.tiltDeg}°)` : '';
    const methodMap = {
      '4-corners': `<span class="detect-pill ok">✓ Đúng 4 góc đen${tiltTxt}</span>`,
      '3-corners-flex': `<span class="detect-pill ok">✓ Linh hoạt 3 góc${tiltTxt}</span>`,
      'paper-flex': `<span class="detect-pill warn">⚠ Khung giấy tự động</span>`,
      'manual-adjust': `<span class="detect-pill warn">⚠ Kéo 4 chấm xanh</span>`
    };
    const aiPill = analysis
      ? (analysis.aiAutoAdapted
          ? `<span class="detect-pill ok">🧠 AI tự chỉnh X/Y (${escHtml(analysis.aiMatchedName)})</span>`
          : `<span class="detect-pill ok">🎯 Khớp tâm (${analysis.fitScore}%)</span>`)
      : '<span class="detect-pill warn">⚠ Đang xem ảnh gốc</span>';

    // NỘI DUNG 5: Mặc định hiển thị Phiếu đầy đủ; CHỈ hiển thị Cắt phách khi giáo viên tự chọn!
    const modePill = isCutMode
      ? '<span class="detect-pill warn">✂ Chế độ Cắt phách</span>'
      : '<span class="detect-pill ok">📄 Phiếu đầy đủ</span>';
    const sbdPill = (analysis && analysis.detectedSbd)
      ? `<span class="detect-pill ok">SBD: ${escHtml(analysis.detectedSbd)}</span>`
      : (isCutMode ? '<span class="detect-pill warn">Mã phách: Đọc AI / Nhập tay</span>' : '<span class="detect-pill ok">AI tự đọc Tên/SBD</span>');
    const codePill = (analysis && analysis.detectedExamCode)
      ? (hasKeys && findKeyByCode(ex, analysis.detectedExamCode)
        ? `<span class="detect-pill ok">Mã đề: ${escHtml(analysis.detectedExamCode)} (Khớp)</span>`
        : `<span class="detect-pill err">Mã đề: ${escHtml(analysis.detectedExamCode)} (Chưa có đáp án)</span>`)
      : '<span class="detect-pill warn">Mã đề: Chọn / Gõ tay</span>';

    $('omrDetectStrip').innerHTML = (methodMap[cornerMethod] || '') + modePill + aiPill + sbdPill + codePill;

    if (!hasKeys) {
      warnEl.style.display = 'flex';
      warnEl.textContent = '⚠️ Chưa có mã đề đáp án nào! Ảnh phiếu đã được tự nắn thẳng 4 góc — hãy vào tab "🔑 Đáp án & Mã đề" để nạp đáp án trước khi tính điểm & lưu.';
      $('btnSaveResult').disabled = true;
      $('resScore').textContent = '--';
      $('resP1Info').textContent = ex ? `0/${ex.structure.p1Count} (--)` : '0/0 (0đ)';
      $('resP2Info').textContent = '--';
      $('resP3Info').textContent = '--';

      try {
        window.HKNOMR.drawOverlay($('scanCanvas').getContext('2d'), sourceCanvas, corners, lastAnalysis, currentStudentAns, null, null, true, scanViewMode, false);
      } catch (_) {
        safeDrawSourceFallback($('scanCanvas'));
      }
      updateFlatViewButton();

      const p1Detected = analysis ? analysis.p1.filter(Boolean).length : 0;
      $('scanReviewWrap').innerHTML = `
        <div class="alert alert-info" style="flex-direction:column;gap:6px">
          <div><b>👁 Chế độ xem trước (Chưa nạp đáp án):</b> Đã tự nắn phẳng &amp; nhận diện được <b>${p1Detected}</b> ô tô Phần I${analysis && analysis.detectedExamCode ? `, Mã đề <b>${escHtml(analysis.detectedExamCode)}</b>` : ''}.</div>
          <div style="font-size:0.8rem">Vào thẻ <b>🔑 Đáp án &amp; Mã đề</b> để nạp đáp án, sau đó quay lại đây để hệ thống tự chấm điểm ngay.</div>
        </div>
      `;
    } else if (codeMismatch) {
      warnEl.style.display = 'flex'; warnEl.textContent = codeMismatch;
      recomputeAndRenderGrade(true);
    } else {
      warnEl.style.display = 'none';
      recomputeAndRenderGrade(false);
    }

    if (autoApplyHeader && state.autoAiOcr !== false && (!$('scanStudentName').value.trim() || !$('scanStudentId').value.trim())) {
      triggerAutoAiHeaderOcr(scanToken);
    }

    if (openPopupAfter && state.advResultPopup !== false) {
      openAdvResultModal();
    }
  }

  function recomputeAndRenderGrade(lockSave = false) {
    const ex = getActiveExam();
    const key = ex ? findKeyByCode(ex, $('scanExamCode').value) : null;
    if (!ex || !key) {
      $('btnSaveResult').disabled = true;
      if (hasLoadedImage) {
        try {
          window.HKNOMR.drawOverlay($('scanCanvas').getContext('2d'), sourceCanvas, corners, lastAnalysis, currentStudentAns, null, null, true, scanViewMode, false);
        } catch (_) {
          safeDrawSourceFallback($('scanCanvas'));
        }
        if ($('advResultModal').classList.contains('open')) refreshAdvResultModalContent();
      }
      updateFlatViewButton();
      return;
    }
    ensureKeyLength(key, ex.structure);

    const g = window.HKNStorage.gradeSubmission(ex.structure, key, currentStudentAns);
    $('resScore').textContent = g.totalScore.toFixed(2);
    $('resP1Info').textContent = `${g.p1Correct}/${g.p1Total} (${g.p1Score}đ)`;
    $('resP2Info').textContent = `${g.p2Score}đ`;
    $('resP3Info').textContent = `${g.p3Score}đ`;
    $('btnSaveResult').disabled = lockSave;

    const prefDarkNums = [], blankNums = [];
    for (let i = 0; i < ex.structure.p1Count; i++) {
      const st = lastAnalysis && lastAnalysis.p1Status ? lastAnalysis.p1Status[i] : 'ok';
      if (st === 'darkest_pref') prefDarkNums.push(i + 1);
      if (!currentStudentAns.p1[i]) blankNums.push(i + 1);
    }
    const revWarn = $('scanReviewWarning');
    const msgs = [];
    if (prefDarkNums.length) msgs.push(`Ưu tiên ô tô đậm nhất tại P.I Câu: ${prefDarkNums.join(', ')}`);
    if (blankNums.length && blankNums.length <= 10) msgs.push(`Bỏ trống (không chấm) P.I Câu: ${blankNums.join(', ')}`);
    if (msgs.length) { revWarn.style.display = 'flex'; revWarn.textContent = '🔎 ' + msgs.join(' | '); }
    else revWarn.style.display = 'none';

    if (hasLoadedImage && corners) {
      try {
        window.HKNOMR.drawOverlay($('scanCanvas').getContext('2d'), sourceCanvas, corners, lastAnalysis, currentStudentAns, key, g, true, scanViewMode, false);
      } catch (_) {
        safeDrawSourceFallback($('scanCanvas'));
      }
      if ($('advResultModal').classList.contains('open')) refreshAdvResultModalContent();
    }
    updateFlatViewButton();

    const wrap = $('scanReviewWrap');
    wrap.innerHTML = '';

    if (ex.structure.p1Count > 0) {
      const h1 = document.createElement('div');
      h1.style.cssText = 'font-weight:800;font-size:0.82rem;color:var(--primary-dark);margin:4px 0';
      h1.textContent = `Phần I (${g.p1Correct}/${g.p1Total} câu · ${g.p1Score}đ)`;
      wrap.appendChild(h1);
      const g1 = document.createElement('div'); g1.className = 'key-grid';
      for (let i = 0; i < ex.structure.p1Count; i++) {
        const chosen = currentStudentAns.p1[i] || '', ans = key.p1[i] || '';
        const st = lastAnalysis && lastAnalysis.p1Status ? lastAnalysis.p1Status[i] : 'ok';
        const row = document.createElement('div');
        row.className = 'q-item' + (st === 'darkest_pref' ? ' flag-darkest' : '');
        row.innerHTML = `<span class="q-num">${String(i + 1).padStart(2, '0')}</span><div class="q-opts"></div>`;
        const ow = row.querySelector('.q-opts');
        OPTIONS.forEach((o) => {
          const b = document.createElement('button');
          b.type = 'button';
          let cls = 'opt-pill';
          if (o === chosen && chosen === ans) cls += ' correct';
          else if (o === chosen && chosen !== ans) cls += ' wrong';
          else if (o === ans && chosen !== ans) cls += ' missed';
          b.className = cls; b.textContent = o;
          b.addEventListener('click', () => {
            currentStudentAns.p1[i] = currentStudentAns.p1[i] === o ? '' : o;
            if (lastAnalysis && lastAnalysis.p1Status) lastAnalysis.p1Status[i] = 'ok';
            recomputeAndRenderGrade(lockSave);
            if (batchFiles.length) saveBatchSnapshot(batchIndex, false);
          });
          ow.appendChild(b);
        });
        g1.appendChild(row);
      }
      wrap.appendChild(g1);
    }

    if (ex.structure.p2Count > 0) {
      const h2 = document.createElement('div');
      h2.style.cssText = 'font-weight:800;font-size:0.82rem;color:var(--primary-dark);margin:10px 0 4px';
      h2.textContent = `Phần II — Đúng/Sai (${g.p2Score}đ)`;
      wrap.appendChild(h2);
      const g2 = document.createElement('div'); g2.className = 'key-grid';
      for (let q = 0; q < ex.structure.p2Count; q++) {
        if (!currentStudentAns.p2[q]) currentStudentAns.p2[q] = ['', '', '', ''];
        const det = g.p2Details[q] || { rightSub: 0, qPts: 0 };
        const card = document.createElement('div'); card.className = 'p2-card';
        card.innerHTML = `<div style="font-weight:800;font-size:0.8rem">Câu ${q + 1} (${det.rightSub}/4 ý · ${det.qPts}đ)</div>`;
        for (let s = 0; s < 4; s++) {
          const chosen = currentStudentAns.p2[q][s] || '', ans = (key.p2[q] && key.p2[q][s]) || '';
          const r = document.createElement('div'); r.className = 'p2-row';
          r.innerHTML = `<span>${SUB_LABELS[s]}</span><div class="q-opts"></div>`;
          const ow = r.querySelector('.q-opts');
          ['Đ', 'S'].forEach((v) => {
            const b = document.createElement('button'); b.type = 'button';
            let cls = 'opt-pill';
            if (v === chosen && chosen === ans) cls += ' correct';
            else if (v === chosen && chosen !== ans) cls += ' wrong';
            else if (v === ans && chosen !== ans) cls += ' missed';
            b.className = cls; b.textContent = v;
            b.addEventListener('click', () => {
              currentStudentAns.p2[q][s] = currentStudentAns.p2[q][s] === v ? '' : v;
              recomputeAndRenderGrade(lockSave);
              if (batchFiles.length) saveBatchSnapshot(batchIndex, false);
            });
            ow.appendChild(b);
          });
          card.appendChild(r);
        }
        g2.appendChild(card);
      }
      wrap.appendChild(g2);
    }

    if (ex.structure.p3Count > 0) {
      const h3 = document.createElement('div');
      h3.style.cssText = 'font-weight:800;font-size:0.82rem;color:var(--primary-dark);margin:10px 0 4px';
      h3.textContent = `Phần III — Điền số (${g.p3Correct}/${g.p3Total} · ${g.p3Score}đ)`;
      wrap.appendChild(h3);
      const g3 = document.createElement('div'); g3.className = 'form-row';
      for (let q = 0; q < ex.structure.p3Count; q++) {
        const val = currentStudentAns.p3[q] || '', ans = key.p3[q] || '';
        const f = document.createElement('div'); f.className = 'field';
        f.innerHTML = `<label>C${q + 1} (ĐA: ${escHtml(ans || '-')})</label><input type="text" value="${escHtml(val)}" maxlength="6">`;
        f.querySelector('input').addEventListener('change', (ev) => {
          currentStudentAns.p3[q] = ev.target.value.trim();
          recomputeAndRenderGrade(lockSave);
          if (batchFiles.length) saveBatchSnapshot(batchIndex, false);
        });
        g3.appendChild(f);
      }
      wrap.appendChild(g3);
    }
  }

  function saveCurrentGradedPaper(silent = false) {
    const ex = getActiveExam();
    const key = ex ? findKeyByCode(ex, $('scanExamCode').value) : null;
    if (!ex || !key) { if (!silent) toast('Chưa có mã đề đáp án hợp lệ! Hãy nạp đáp án trước khi lưu.'); return false; }

    const studentId = $('scanStudentId').value.trim() || `HV${String(ex.results.length + 1).padStart(4, '0')}`;
    const matched = lookupStudentInExam(ex, studentId);
    const studentName = $('scanStudentName').value.trim() || (matched ? matched.name : '(Chưa nhập tên)');
    const activeCl = getClassById(ex.classId);
    const className = ($('scanStudentClass') ? $('scanStudentClass').value.trim() : '') || (activeCl ? activeCl.name : '');
    const g = window.HKNStorage.gradeSubmission(ex.structure, key, currentStudentAns);

    let gradedImage = '';
    if (hasLoadedImage && corners) {
      try {
        const saveMode = (lastAnalysis && lastAnalysis.rectCanvas) ? 'flat' : 'orig';
        const fullClean = document.createElement('canvas');
        window.HKNOMR.drawOverlay(fullClean.getContext('2d'), sourceCanvas, corners, lastAnalysis, currentStudentAns, key, g, false, saveMode, false);
        const sc = Math.min(1, 780 / fullClean.width);
        const small = document.createElement('canvas');
        small.width = Math.round(fullClean.width * sc); small.height = Math.round(fullClean.height * sc);
        small.getContext('2d').drawImage(fullClean, 0, 0, small.width, small.height);
        gradedImage = small.toDataURL('image/jpeg', 0.78);
      } catch (_) {}
    }

    const record = {
      uid: Date.now() + '_' + Math.random().toString(36).slice(2, 6),
      studentId, studentName, className, examCode: key.code,
      p1Correct: g.p1Correct, p1Total: g.p1Total, p1Score: g.p1Score,
      p2Score: g.p2Score, p3Score: g.p3Score, score: g.totalScore,
      answers: JSON.parse(JSON.stringify(currentStudentAns)),
      gradedImage,
      gradedAt: new Date().toLocaleString('vi-VN')
    };

    const dupIdx = ex.results.findIndex((r) => r.studentId === studentId);
    if (dupIdx !== -1) {
      if (silent || confirm(`SBD ${studentId} (${studentName}) đã có trong lịch sử (${ex.results[dupIdx].score.toFixed(2)}đ). OK để CẬP NHẬT điểm mới (${g.totalScore.toFixed(2)}đ)?`)) {
        ex.results[dupIdx] = record;
      } else ex.results.push(record);
    } else ex.results.push(record);

    if (batchFiles.length) saveBatchSnapshot(batchIndex, true);
    persist();
    renderExamDetail();
    updateBatchBar();
    if (!silent) toast(`Đã lưu lịch sử: ${studentName} (${studentId}${className ? ' · ' + className : ''}) · Đề ${key.code} · ${g.totalScore.toFixed(2)}đ!`);
    return true;
  }

  function initCanvasCornerDrag() {
    const canvas = $('scanCanvas');
    const getPos = (ev) => {
      const rect = canvas.getBoundingClientRect();
      const cx = ev.touches ? ev.touches[0].clientX : ev.clientX;
      const cy = ev.touches ? ev.touches[0].clientY : ev.clientY;
      return { x: ((cx - rect.left) / rect.width) * canvas.width, y: ((cy - rect.top) / rect.height) * canvas.height };
    };
    const onDown = (ev) => {
      if (!hasLoadedImage || !corners) return;
      if (scanViewMode === 'flat') {
        toast('Đang xem ảnh nắn phẳng. Bấm "📐 Đang xem ảnh đã nắn phẳng" để chuyển sang ảnh gốc kéo 4 góc!');
        return;
      }
      const pt = getPos(ev);
      const hitR = Math.max(30, canvas.width * 0.042);
      draggingCorner = corners.findIndex((c) => Math.hypot(c.x - pt.x, c.y - pt.y) <= hitR);
      if (draggingCorner !== -1) ev.preventDefault();
    };
    const onMove = (ev) => {
      if (draggingCorner === -1 || !corners) return;
      ev.preventDefault();
      const pt = getPos(ev);
      corners[draggingCorner] = { x: Math.max(0, Math.min(canvas.width, pt.x)), y: Math.max(0, Math.min(canvas.height, pt.y)) };
      const ex = getActiveExam(), key = ex ? findKeyByCode(ex, $('scanExamCode').value) : null;
      window.HKNOMR.drawOverlay(canvas.getContext('2d'), sourceCanvas, corners, lastAnalysis, currentStudentAns, key, null, true, 'orig', false);
    };
    const onUp = () => { if (draggingCorner !== -1) { draggingCorner = -1; runOMRGrading(true, false); if (batchFiles.length) saveBatchSnapshot(batchIndex, false); } };

    canvas.addEventListener('mousedown', onDown); window.addEventListener('mousemove', onMove); window.addEventListener('mouseup', onUp);
    canvas.addEventListener('touchstart', onDown, { passive: false }); window.addEventListener('touchmove', onMove, { passive: false }); window.addEventListener('touchend', onUp);
  }

  // ---- CAMERA QUÉT 4 GÓC TOÀN MÀN HÌNH (HKN-ScanTN) ----
  function playSnapBeep() {
    try {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return;
      const ctx = new AC();
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(1180, ctx.currentTime);
      gain.gain.setValueAtTime(0.08, ctx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.09);
      osc.connect(gain); gain.connect(ctx.destination);
      osc.start(); osc.stop(ctx.currentTime + 0.1);
      setTimeout(() => { try { ctx.close(); } catch (_) {} }, 160);
    } catch (_) {}
  }

  async function acquireScreenWakeLock() {
    try {
      if (navigator.wakeLock && navigator.wakeLock.request && !camWakeLock) {
        camWakeLock = await navigator.wakeLock.request('screen');
        camWakeLock.addEventListener('release', () => { camWakeLock = null; });
      }
    } catch (_) {}
  }

  function releaseScreenWakeLock() {
    if (camWakeLock) {
      try { camWakeLock.release(); } catch (_) {}
      camWakeLock = null;
    }
  }

  function getAdvTargetBoxesForViewport(W, H) {
    // Bố cục chuẩn TNmaker nâng cao:
    // - Trên điện thoại dọc (W < H): 4 khung sáng bám sát 2 mép trái/phải màn hình giống 100% TNmaker (26% rộng x 20% cao phiếu),
    //   giữ khoảng thoáng trên 8% để không mất phần Họ tên / SBD đầu phiếu!
    // - Trên máy tính / màn hình ngang (W >= H): khung A4 dọc căn giữa (tỷ lệ 0.72) để Webcam 16:9 bắt nét cực cao.
    const isPortraitPhone = W < H;
    const safeTop = isPortraitPhone ? Math.max(58, H * 0.075) : Math.max(66, H * 0.09);
    const safeBot = isPortraitPhone ? Math.max(108, H * 0.145) : Math.max(104, H * 0.14);
    const availH = Math.max(240, H - safeTop - safeBot);

    let sheetW, sheetH, x0, y0, bw, bh;
    if (isPortraitPhone) {
      sheetW = W;
      sheetH = Math.min(availH, Math.round(W * 1.48));
      x0 = 0;
      y0 = safeTop + Math.max(0, (availH - sheetH) * 0.35);
      bw = Math.round(sheetW * 0.27);
      bh = Math.round(sheetH * 0.21);
    } else {
      const availW = Math.max(200, W - 20);
      sheetW = Math.min(availW, availH * 0.72);
      sheetH = sheetW / 0.72;
      if (sheetH > availH) { sheetH = availH; sheetW = sheetH * 0.72; }
      x0 = (W - sheetW) / 2;
      y0 = safeTop + (availH - sheetH) / 2;
      bw = Math.round(sheetW * 0.29);
      bh = Math.round(sheetH * 0.21);
    }

    return {
      sheetRect: { x: x0, y: y0, w: sheetW, h: sheetH },
      boxesPx: [
        { x: x0, y: y0, w: bw, h: bh },
        { x: x0 + sheetW - bw, y: y0, w: bw, h: bh },
        { x: x0 + sheetW - bw, y: y0 + sheetH - bh, w: bw, h: bh },
        { x: x0, y: y0 + sheetH - bh, w: bw, h: bh }
      ]
    };
  }

  function mapScreenBoxToVideoRel(boxPx, viewW, viewH, vidW, vidH) {
    const scale = Math.max(viewW / vidW, viewH / vidH);
    const dispW = vidW * scale, dispH = vidH * scale;
    const offX = (viewW - dispW) / 2, offY = (viewH - dispH) / 2;
    const toRelX = (px) => Math.max(0, Math.min(1, (px - offX) / dispW));
    const toRelY = (py) => Math.max(0, Math.min(1, (py - offY) / dispH));
    return {
      x0: toRelX(boxPx.x), y0: toRelY(boxPx.y),
      x1: toRelX(boxPx.x + boxPx.w), y1: toRelY(boxPx.y + boxPx.h),
      fromRelX: (rx) => offX + rx * dispW,
      fromRelY: (ry) => offY + ry * dispH,
      dispW, dispH, offX, offY
    };
  }

  function updateCornerDotsUI(foundScreen) {
    const wrap = $('advCamCornerDots');
    if (!wrap) return;
    wrap.querySelectorAll('.cam-cdot').forEach((el) => {
      const idx = Number(el.dataset.c);
      el.classList.toggle('hit', Boolean(foundScreen && foundScreen[idx]));
    });
  }

  // VẼ TRỰC TIẾP VIDEO CAMERA + 4 KHUNG SÁNG KIỂU TNMAKER LÊN CÙNG 1 CANVAS TOÀN MÀN HÌNH
  // => CHẤM DỨT 100% LỖI MÀN HÌNH ĐEN / SẬP TỐI SAU 1 GIÂY TRÊN IPHONE (iOS SAFARI) VÀ ANDROID!
  function drawAdvCameraComposite(ovCanvas, videoEl, layout, liveResult) {
    const W = ovCanvas.width, H = ovCanvas.height;
    const ctx = ovCanvas.getContext('2d');
    ctx.clearRect(0, 0, W, H);

    // 1. Vẽ luồng Camera trực tiếp toàn màn hình theo chuẩn object-fit: cover
    if (videoEl && videoEl.readyState >= 2 && videoEl.videoWidth > 0 && videoEl.videoHeight > 0) {
      const vidW = videoEl.videoWidth, vidH = videoEl.videoHeight;
      const scale = Math.max(W / vidW, H / vidH);
      const dispW = vidW * scale, dispH = vidH * scale;
      const offX = (W - dispW) / 2, offY = (H - dispH) / 2;
      ctx.drawImage(videoEl, offX, offY, dispW, dispH);
    } else {
      ctx.fillStyle = '#0b162a';
      ctx.fillRect(0, 0, W, H);
    }

    // 2. Phủ màng xám dịu kiểu TNmaker (rgba 34%) CHỪA TRỐNG 4 KHUNG SÁNG TUYỆT ĐỐI ở 4 góc bằng quy tắc evenodd
    //    (Không bao giờ phủ đen đặc — toàn bộ tờ phiếu vẫn sáng rõ để giáo viên canh góc thoải mái!)
    ctx.save();
    ctx.beginPath();
    ctx.rect(0, 0, W, H);
    layout.boxesPx.forEach((b) => {
      ctx.rect(b.x, b.y, b.w, b.h);
    });
    ctx.fillStyle = 'rgba(0, 0, 0, 0.34)';
    ctx.fill('evenodd');

    // 3. Vẽ khung viền mảnh + góc chữ L nổi bật ở 4 ô sáng (tự chuyển xanh lá khi từng góc khóa đúng ô vuông đen)
    layout.boxesPx.forEach((b, idx) => {
      const hit = liveResult && liveResult.foundScreen && liveResult.foundScreen[idx];
      ctx.strokeStyle = hit ? '#22c55e' : 'rgba(255, 255, 255, 0.65)';
      ctx.lineWidth = hit ? 3.5 : 1.6;
      ctx.strokeRect(b.x, b.y, b.w, b.h);

      const len = 18;
      ctx.strokeStyle = hit ? '#22c55e' : '#ffffff';
      ctx.lineWidth = hit ? 5 : 3.5;
      ctx.beginPath();
      if (idx === 0) { ctx.moveTo(b.x, b.y + len); ctx.lineTo(b.x, b.y); ctx.lineTo(b.x + len, b.y); }
      if (idx === 1) { ctx.moveTo(b.x + b.w - len, b.y); ctx.lineTo(b.x + b.w, b.y); ctx.lineTo(b.x + b.w, b.y + len); }
      if (idx === 2) { ctx.moveTo(b.x + b.w, b.y + b.h - len); ctx.lineTo(b.x + b.w, b.y + b.h); ctx.lineTo(b.x + b.w - len, b.y + b.h); }
      if (idx === 3) { ctx.moveTo(b.x + len, b.y + b.h); ctx.lineTo(b.x, b.y + b.h); ctx.lineTo(b.x, b.y + b.h - len); }
      ctx.stroke();

      if (hit) {
        ctx.beginPath();
        ctx.arc(hit.x, hit.y, 8, 0, Math.PI * 2);
        ctx.fillStyle = '#22c55e';
        ctx.fill();
        ctx.strokeStyle = '#ffffff';
        ctx.lineWidth = 2.4;
        ctx.stroke();
      }
    });

    // 4. Khi thấy đủ 4/4 góc thực: viền vàng cam nếu ảnh còn mờ/nghiêng/xa, chuyển XANH LÁ RỰC RỠ khi đạt đủ chuẩn nét 5 lớp!
    if (liveResult && liveResult.validQuad && liveResult.foundScreen && liveResult.foundScreen.every(Boolean)) {
      const pts = liveResult.foundScreen;
      ctx.strokeStyle = liveResult.qualityPassed ? '#22c55e' : '#f59e0b';
      ctx.lineWidth = liveResult.qualityPassed ? 4.0 : 3.0;
      ctx.beginPath();
      ctx.moveTo(pts[0].x, pts[0].y);
      for (let i = 1; i < 4; i++) ctx.lineTo(pts[i].x, pts[i].y);
      ctx.closePath();
      ctx.stroke();
    }
    ctx.restore();
  }

  function startAdvCameraLoop() {
    clearInterval(camLiveTimer);
    clearInterval(camKeepAliveTimer);
    cancelAnimationFrame(camRenderRaf);
    camLiveLockCount = 0;
    camLastRoiRel = null;
    camLastFoundRel = null;
    camPrevQuadScreen = null;
    camLastLiveResult = null;
    camOpenedAt = Date.now();
    let camSnapping = false;

    const ov = $('advCamOverlay');
    const pill = $('advCamStatusPill');
    const v = $('advCamVideo');
    const CORNER_NAMES = ['Trên-Trái', 'Trên-Phải', 'Dưới-Phải', 'Dưới-Trái'];

    // 1. Vòng vẽ mượt 60fps: giữ màn hình camera & 4 ô sáng luôn hiển thị sáng rõ, không bao giờ tối sụp!
    const renderLoop = () => {
      if (!$('advCamModal') || !$('advCamModal').classList.contains('open')) return;
      const W = ov.clientWidth || window.innerWidth;
      const H = ov.clientHeight || window.innerHeight;
      if (W > 0 && H > 0 && (ov.width !== W || ov.height !== H)) { ov.width = W; ov.height = H; }
      const layout = getAdvTargetBoxesForViewport(ov.width || W, ov.height || H);
      drawAdvCameraComposite(ov, v, layout, camLastLiveResult);
      camRenderRaf = requestAnimationFrame(renderLoop);
    };
    camRenderRaf = requestAnimationFrame(renderLoop);

    // 2. Bộ canh giữ luồng Video (chống iOS Low Power Mode tạm dừng video sau 1s!)
    camKeepAliveTimer = setInterval(() => {
      if (camSnapping || !$('advCamModal').classList.contains('open')) return;
      if (v && camStream) {
        const track = camStream.getVideoTracks()[0];
        if (!track || track.readyState === 'ended') {
          if (!camRestarting) {
            camRestarting = true;
            acquireCameraStream(camActiveDeviceId).then((newStream) => {
              camRestarting = false;
              if (!$('advCamModal').classList.contains('open')) {
                newStream.getTracks().forEach((t) => t.stop());
                return;
              }
              camStream = newStream;
              v.srcObject = newStream;
              v.play().catch(() => {});
            }).catch(() => { camRestarting = false; });
          }
        } else if (v.paused) {
          v.play().catch(() => {});
        }
      }
      acquireScreenWakeLock();
    }, 700);

    // 3. Vòng phân tích 4 góc thực chu kỳ 110ms:
    //    - Bỏ qua tự chụp trong 700ms đầu khi ống kính mới lấy nét (chống chụp nhầm sau 1s!)
    //    - BẮT BUỘC nhận đủ 4/4 góc vuông đen thật của tờ phiếu + ổn định 2 nhịp (~220ms) mới đủ điều kiện dừng & chuyển bước!
    camLiveTimer = setInterval(() => {
      if (camSnapping || !camStream || !v || v.readyState < 2 || !v.videoWidth || !v.videoHeight) return;
      const W = ov.width || ov.clientWidth || window.innerWidth;
      const H = ov.height || ov.clientHeight || window.innerHeight;
      if (!W || !H) return;

      const layout = getAdvTargetBoxesForViewport(W, H);
      const mappers = layout.boxesPx.map((b) => mapScreenBoxToVideoRel(b, W, H, v.videoWidth, v.videoHeight));
      const sheetMap = mapScreenBoxToVideoRel(layout.sheetRect, W, H, v.videoWidth, v.videoHeight);
      const roiRel = {
        x0: Math.max(0, sheetMap.x0 - 0.04),
        y0: Math.max(0, sheetMap.y0 - 0.04),
        x1: Math.min(1, sheetMap.x1 + 0.04),
        y1: Math.min(1, sheetMap.y1 + 0.04)
      };
      camLastRoiRel = {
        x0: Math.max(0, sheetMap.x0 - 0.05),
        y0: Math.max(0, sheetMap.y0 - (sheetMap.y1 - sheetMap.y0) * 0.18),
        x1: Math.min(1, sheetMap.x1 + 0.05),
        y1: Math.min(1, sheetMap.y1 + 0.06)
      };

      let det = null;
      try {
        det = window.HKNOMR.detectCameraTargetZones(v, mappers, camScratchCanvas, roiRel);
      } catch (_) {}

      const foundScreen = [null, null, null, null];
      if (det && det.foundRel) {
        for (let i = 0; i < 4; i++) {
          if (det.foundRel[i]) {
            foundScreen[i] = {
              x: mappers[i].fromRelX(det.foundRel[i].x),
              y: mappers[i].fromRelY(det.foundRel[i].y)
            };
          }
        }
      }

      camLastLiveResult = det ? { foundScreen, validQuad: det.validQuad, qualityPassed: det.qualityPassed } : null;
      updateCornerDotsUI(foundScreen);

      const holdBar = $('advCamHoldBar');
      const holdFill = $('advCamHoldFill');
      const autoOn = $('chkAdvCamAuto') && $('chkAdvCamAuto').checked;
      const warmedUp = (Date.now() - camOpenedAt) >= 850;
      const REQUIRED_STEADY_TICKS = 4; // ~440ms giữ yên rõ nét tuyệt đối — không bao giờ chụp vội ảnh mờ!

      // CỔNG KIỂM ĐỊNH 5 LỚP: CHỈ DỪNG CAMERA CHẤM ĐIỂM KHI 4/4 GÓC KHỚP + RÕ NÉT + ĐẦY ĐỦ + KHÔNG NGHIÊNG + GIỮ YÊN!
      if (det && det.validQuad && det.hits === 4 && foundScreen.every(Boolean)) {
        camLastFoundRel = det.foundRel;

        if (!det.qualityPassed) {
          camPrevQuadScreen = null;
          camLiveLockCount = 0;
          pill.classList.remove('locked');
          pill.classList.add('warn');
          pill.textContent = det.failMessage || '⚠ Canh thẳng và giữ chắc tay cho ảnh rõ nét hơn';
          if (holdBar) holdBar.classList.remove('show');
          if (holdFill) holdFill.style.width = '0%';
        } else {
          let isSteady = true;
          if (camPrevQuadScreen) {
            let maxDrift = 0;
            for (let i = 0; i < 4; i++) {
              const d = Math.hypot(foundScreen[i].x - camPrevQuadScreen[i].x, foundScreen[i].y - camPrevQuadScreen[i].y);
              if (d > maxDrift) maxDrift = d;
            }
            isSteady = maxDrift <= 18;
          }
          camPrevQuadScreen = foundScreen.map((p) => ({ x: p.x, y: p.y }));

          if (warmedUp && isSteady) camLiveLockCount = Math.min(REQUIRED_STEADY_TICKS, camLiveLockCount + 1);
          else camLiveLockCount = 1;

          pill.classList.remove('warn');
          pill.classList.add('locked');
          const pct = Math.round((camLiveLockCount / REQUIRED_STEADY_TICKS) * 100);
          if (holdBar) holdBar.classList.toggle('show', autoOn);
          if (holdFill) holdFill.style.width = `${pct}%`;

          if (!autoOn) {
            pill.textContent = '✓ Ảnh đạt chuẩn nét 4/4 góc! Bấm 📸 để chụp ngay';
          } else if (camLiveLockCount >= REQUIRED_STEADY_TICKS) {
            pill.textContent = '✓ Ảnh rõ nét chuẩn 4/4 góc — Đang chụp & chấm!';
            camSnapping = true;
            clearInterval(camLiveTimer); camLiveTimer = 0;
            clearInterval(camKeepAliveTimer); camKeepAliveTimer = 0;
            const stage = $('advCamModal').querySelector('.adv-cam-stage');
            if (stage) { stage.classList.remove('snap-flash'); void stage.offsetWidth; stage.classList.add('snap-flash'); }
            playSnapBeep();
            setTimeout(() => captureFromAdvCameraAndGrade(), 50);
            return;
          } else {
            pill.textContent = `✓ Đạt chuẩn nét! Giữ yên (${camLiveLockCount}/${REQUIRED_STEADY_TICKS})...`;
          }
        }
      } else {
        camLastFoundRel = null;
        camPrevQuadScreen = null;
        camLiveLockCount = 0;
        pill.classList.remove('locked', 'warn');
        if (holdBar) holdBar.classList.remove('show');
        if (holdFill) holdFill.style.width = '0%';
        const h = det ? det.hits : 0;
        if (h === 3) {
          const missIdx = foundScreen.findIndex((p) => !p);
          pill.textContent = `Đã khớp 3/4 góc — Đưa góc ${CORNER_NAMES[missIdx] || 'còn lại'} vào ô sáng`;
        } else if (h > 0) {
          pill.textContent = `Đã khớp ${h}/4 góc — Canh từ từ đủ 4 góc đen vào 4 khung sáng`;
        } else {
          pill.textContent = 'Đưa 4 ô vuông đen ở 4 góc phiếu vào 4 khung sáng';
        }
      }
    }, 110);
  }

  function captureFromAdvCameraAndGrade() {
    const v = $('advCamVideo');
    if (!v || !v.videoWidth || !v.videoHeight) {
      toast('Camera chưa sẵn sàng khung hình — vui lòng đợi 1 giây rồi thử lại.');
      return;
    }
    const vidW = v.videoWidth, vidH = v.videoHeight;

    let sx = 0, sy = 0, sW = vidW, sH = vidH;
    if (camLastRoiRel && (camLastRoiRel.x1 - camLastRoiRel.x0) >= 0.20 && (camLastRoiRel.y1 - camLastRoiRel.y0) >= 0.35) {
      sx = Math.max(0, Math.floor(camLastRoiRel.x0 * vidW));
      sy = Math.max(0, Math.floor(camLastRoiRel.y0 * vidH));
      sW = Math.min(vidW - sx, Math.ceil((camLastRoiRel.x1 - camLastRoiRel.x0) * vidW));
      sH = Math.min(vidH - sy, Math.ceil((camLastRoiRel.y1 - camLastRoiRel.y0) * vidH));
    }

    const maxDim = isMobileDevice() ? 1680 : 1800;
    const sc = Math.min(1, maxDim / Math.max(sW, sH));
    const snap = document.createElement('canvas');
    snap.width = Math.max(1, Math.round(sW * sc));
    snap.height = Math.max(1, Math.round(sH * sc));
    const sctx = snap.getContext('2d');
    sctx.fillStyle = '#ffffff';
    sctx.fillRect(0, 0, snap.width, snap.height);
    sctx.drawImage(v, sx, sy, sW, sH, 0, 0, snap.width, snap.height);

    stopCamera();
    prefetchGeneration++; prefetchInProgress.clear(); batchFiles = []; batchCache = []; updateBatchBar();
    loadImageIntoScanner(snap, { filename: 'Camera_' + Date.now() + '.jpg', openAdvPopup: true });
    snap.width = 0; snap.height = 0;
    toast('✓ Đã khóa chuẩn 4/4 góc phiếu, tự nắn phẳng & chấm xong!');
  }

  async function populateCameraList(activeId = '') {
    if (!navigator.mediaDevices || !navigator.mediaDevices.enumerateDevices) return;
    const cams = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === 'videoinput');
    camDeviceIds = cams.map((c) => c.deviceId);
    const idx = camDeviceIds.indexOf(activeId);
    if (idx >= 0) camDeviceIdx = idx;

    const sel = $('advCamSelect');
    if (sel) {
      sel.innerHTML = '';
      cams.forEach((d, i) => {
        const o = document.createElement('option');
        o.value = d.deviceId; o.textContent = d.label || `Cam ${i + 1}`;
        sel.appendChild(o);
      });
      if (activeId) sel.value = activeId;
      sel.style.display = cams.length > 1 ? 'inline-block' : 'none';
    }
    if ($('btnAdvCamSwitch')) $('btnAdvCamSwitch').style.display = cams.length > 1 ? 'inline-flex' : 'none';
  }

  async function acquireCameraStream(deviceId = '') {
    const mobile = isMobileDevice();
    const candidates = deviceId
      ? [
          { video: { deviceId: { exact: deviceId }, width: { ideal: mobile ? 1280 : 1920 }, height: { ideal: mobile ? 720 : 1080 } }, audio: false },
          { video: { deviceId: { exact: deviceId } }, audio: false }
        ]
      : (mobile
          ? [
              { video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 }, height: { ideal: 720 } }, audio: false },
              { video: { facingMode: 'environment' }, audio: false },
              { video: true, audio: false }
            ]
          : [
              { video: { facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1080 } }, audio: false },
              { video: true, audio: false }
            ]);
    let lastErr = null;
    for (const c of candidates) {
      try {
        return await navigator.mediaDevices.getUserMedia(c);
      } catch (e) {
        lastErr = e;
      }
    }
    throw lastErr || new Error('Không truy cập được Camera.');
  }

  async function startCamera(deviceId = '') {
    stopCamera();
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      alert(location.protocol === 'file:'
        ? 'Trình duyệt khóa Camera khi mở tệp cục bộ (file://).\nHãy mở bản Web HTTPS trên GitHub Pages (https://huynhkhanhnhi.github.io/HKN-ScanTN/) hoặc cài tệp HKN-ScanTN.msi để dùng Camera quét 4 góc!'
        : 'Thiết bị không hỗ trợ Camera. Hãy mở trực tiếp bằng Safari (iPhone) hoặc Chrome (Android), không mở trong Zalo.');
      return;
    }

    camActiveDeviceId = deviceId || '';
    const modal = $('advCamModal');
    modal.style.transform = '';
    modal.style.opacity = '';
    modal.classList.remove('swiping');
    modal.classList.add('open');
    if ($('chkAdvCamAuto')) $('chkAdvCamAuto').checked = state.autoCapture !== false;
    if ($('advCamStatusPill')) {
      $('advCamStatusPill').classList.remove('locked');
      $('advCamStatusPill').textContent = 'Đang khởi động Camera 4 góc...';
    }
    updateCornerDotsUI(null);
    acquireScreenWakeLock();

    // Chuẩn bị trước phần tử video nội tuyến ngay trong thao tác chạm của người dùng (quan trọng trên iOS Safari!)
    const v = $('advCamVideo');
    v.setAttribute('playsinline', '');
    v.setAttribute('webkit-playsinline', '');
    v.setAttribute('muted', '');
    v.setAttribute('autoplay', '');
    v.setAttribute('disablepictureinpicture', '');
    v.playsInline = true;
    v.muted = true;
    v.defaultMuted = true;
    v.autoplay = true;
    v.controls = false;
    v.disablePictureInPicture = true;
    v.disableRemotePlayback = true;
    v.setAttribute('x-webkit-airplay', 'deny');
    if (!v._hknInlineGuarded) {
      v._hknInlineGuarded = true;
      v.addEventListener('webkitbeginfullscreen', () => {
        try { if (typeof v.webkitExitFullscreen === 'function') v.webkitExitFullscreen(); } catch (_) {}
      });
      v.addEventListener('enterpictureinpicture', () => {
        try { if (document.pictureInPictureElement && document.exitPictureInPicture) document.exitPictureInPicture(); } catch (_) {}
      });
    }

    try {
      camStream = await acquireCameraStream(deviceId);
      v.srcObject = camStream;

      if (v.readyState < 1) {
        await new Promise((resolve) => {
          const done = () => { v.removeEventListener('loadedmetadata', done); resolve(); };
          v.addEventListener('loadedmetadata', done, { once: true });
          setTimeout(done, 2500);
        });
      }

      try { await v.play(); } catch (_) {}

      if (v.webkitDisplayingFullscreen && typeof v.webkitExitFullscreen === 'function') {
        try { v.webkitExitFullscreen(); } catch (_) {}
      }

      const track = camStream.getVideoTracks()[0];
      camTorchOn = false;
      const caps = (track && track.getCapabilities) ? track.getCapabilities() : {};
      if ($('btnAdvCamFlash')) $('btnAdvCamFlash').style.display = caps.torch ? 'inline-flex' : 'none';
      if (track && track.getSettings && track.getSettings().deviceId) {
        camActiveDeviceId = track.getSettings().deviceId;
      }
      populateCameraList(camActiveDeviceId).catch(() => {});
      startAdvCameraLoop();
    } catch (err) {
      stopCamera();
      const name = (err && err.name) || '';
      let msg = 'Không mở được Camera trực tiếp: ' + ((err && err.message) || 'Vui lòng cấp quyền Máy ảnh.');
      if (name === 'NotAllowedError' || name === 'PermissionDeniedError') {
        msg = 'Trình duyệt đang chặn quyền Máy ảnh!\n• Trên máy tính: bấm biểu tượng ổ khóa / máy ảnh ở thanh địa chỉ → chọn "Cho phép" rồi tải lại.\n• Trên iPhone: Cài đặt → Safari → Camera → Cho phép.\n• Trên Android: Cài đặt trang web → Máy ảnh → Cho phép.';
      } else if (name === 'NotReadableError' || name === 'TrackStartError') {
        msg = 'Camera đang được ứng dụng khác sử dụng (VD: Zoom, Zalo, Camera Windows). Hãy tắt ứng dụng kia rồi thử lại.';
      } else if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
        msg = 'Không tìm thấy thiết bị Camera trên máy này.';
      }
      if (isMobileDevice() && $('fileNativeCamInput')) {
        if (confirm(msg + '\n\nBấm OK để mở ngay ứng dụng Máy ảnh gốc của điện thoại để chụp & tự nắn phẳng chấm luôn!')) {
          $('fileNativeCamInput').click();
        }
      } else {
        alert(msg);
      }
    }
  }

  function stopCamera() {
    clearInterval(camLiveTimer);
    camLiveTimer = 0;
    clearInterval(camKeepAliveTimer);
    camKeepAliveTimer = 0;
    cancelAnimationFrame(camRenderRaf);
    camRenderRaf = 0;
    camLiveLockCount = 0;
    camTorchOn = false;
    camLastLiveResult = null;
    camPrevQuadScreen = null;
    camRestarting = false;
    releaseScreenWakeLock();
    if (camStream) { camStream.getTracks().forEach((t) => t.stop()); camStream = null; }
    if ($('advCamModal')) {
      $('advCamModal').classList.remove('open', 'swiping');
      $('advCamModal').style.transform = '';
      $('advCamModal').style.opacity = '';
    }
    if ($('advCamSwipeHint')) {
      $('advCamSwipeHint').classList.remove('show', 'ready');
    }
    if ($('advCamHoldBar')) $('advCamHoldBar').classList.remove('show');
    if ($('advCamHoldFill')) $('advCamHoldFill').style.width = '0%';
    if ($('advCamVideo')) {
      try { $('advCamVideo').pause(); } catch (_) {}
      $('advCamVideo').srcObject = null;
    }
  }

  // CỬ CHỈ VUỐT NGANG ĐỂ THOÁT CAMERA (GIỐNG TNMAKER — HOẠT ĐỘNG MƯỢT TRÊN CẢ iOS, ANDROID & MÁY TÍNH!)
  function attachHorizontalSwipeToClose(modalEl, onClose, hintEl) {
    if (!modalEl) return;
    let startX = 0, startY = 0, startT = 0, curDx = 0, dragging = false, decided = false;

    const isInteractive = (target) => Boolean(target && target.closest && target.closest('button, input, select, label, a, textarea'));

    const onStart = (x, y, target) => {
      if (!modalEl.classList.contains('open') || isInteractive(target)) return;
      startX = x; startY = y; startT = Date.now(); curDx = 0;
      dragging = true; decided = false;
    };

    const onMove = (x, y, ev) => {
      if (!dragging) return;
      const dx = x - startX, dy = y - startY;
      if (!decided) {
        if (Math.hypot(dx, dy) < 12) return;
        if (Math.abs(dx) > Math.abs(dy) * 1.15) {
          decided = true;
          modalEl.classList.add('swiping');
        } else {
          dragging = false;
          return;
        }
      }
      if (ev && ev.cancelable) ev.preventDefault();
      curDx = dx;
      const w = modalEl.clientWidth || window.innerWidth || 390;
      modalEl.style.transform = `translateX(${dx}px)`;
      modalEl.style.opacity = String(Math.max(0.35, 1 - Math.abs(dx) / (w * 1.15)));
      if (hintEl) {
        hintEl.classList.add('show');
        const ready = Math.abs(dx) >= 82;
        hintEl.classList.toggle('ready', ready);
        hintEl.textContent = ready ? '✓ Thả tay để thoát' : (dx > 0 ? '→ Vuốt ngang để thoát' : '← Vuốt ngang để thoát');
      }
    };

    const onEnd = () => {
      if (!dragging) return;
      dragging = false;
      modalEl.classList.remove('swiping');
      if (hintEl) hintEl.classList.remove('show', 'ready');
      if (!decided) return;

      const dt = Math.max(1, Date.now() - startT);
      const velocity = Math.abs(curDx) / dt;
      const shouldExit = Math.abs(curDx) >= 82 || (Math.abs(curDx) >= 48 && velocity >= 0.48);

      if (shouldExit) {
        const dir = curDx >= 0 ? '100%' : '-100%';
        modalEl.style.transform = `translateX(${dir})`;
        modalEl.style.opacity = '0';
        setTimeout(() => {
          modalEl.style.transform = '';
          modalEl.style.opacity = '';
          onClose();
        }, 180);
      } else {
        modalEl.style.transform = '';
        modalEl.style.opacity = '';
      }
    };

    modalEl.addEventListener('touchstart', (e) => {
      if (e.touches && e.touches.length === 1) onStart(e.touches[0].clientX, e.touches[0].clientY, e.target);
    }, { passive: true });
    modalEl.addEventListener('touchmove', (e) => {
      if (e.touches && e.touches.length === 1) onMove(e.touches[0].clientX, e.touches[0].clientY, e);
    }, { passive: false });
    modalEl.addEventListener('touchend', onEnd, { passive: true });
    modalEl.addEventListener('touchcancel', onEnd, { passive: true });

    // Hỗ trợ kéo chuột ngang trên máy tính để thoát tương tự
    modalEl.addEventListener('mousedown', (e) => { if (e.button === 0) onStart(e.clientX, e.clientY, e.target); });
    window.addEventListener('mousemove', (e) => { if (dragging) onMove(e.clientX, e.clientY, e); });
    window.addEventListener('mouseup', () => { if (dragging) onEnd(); });
  }

  async function loadImageElementFromBlob(file) {
    // 1. Ưu tiên Image + ObjectURL (iOS Safari & Android Chrome tự xoay EXIF và giải mã HEIC/JPEG chuẩn xác nhất!)
    try {
      return await new Promise((resolve, reject) => {
        const img = new Image();
        const url = URL.createObjectURL(file);
        const finish = () => { URL.revokeObjectURL(url); resolve(img); };
        img.onload = () => {
          if (typeof img.decode === 'function') img.decode().then(finish).catch(finish);
          else finish();
        };
        img.onerror = (e) => { URL.revokeObjectURL(url); reject(e); };
        img.src = url;
      });
    } catch (_) {}

    // 2. Dự phòng FileReader DataURL (tránh lỗi một số WebView Android cũ không đọc được ObjectURL)
    return await new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => {
        const img = new Image();
        img.onload = () => resolve(img);
        img.onerror = reject;
        img.src = reader.result;
      };
      reader.onerror = reject;
      reader.readAsDataURL(file);
    });
  }

  async function loadFileIntoScanner(item, openPopup = false) {
    stopCamera();
    if (!item) return;
    const fname = item.name || '';
    if (item.isCanvasItem && item.canvas) {
      loadImageIntoScanner(item.canvas, { filename: fname, openAdvPopup: openPopup });
      return;
    }
    if (window.HKNPdf && window.HKNPdf.isPdfFile(item)) {
      toast(`Đang chuyển trang PDF "${fname}" sang ảnh chuẩn...`);
      const { canvas } = await window.HKNPdf.renderPdfFirstPage(item, isMobileDevice() ? 1680 : 1800);
      loadImageIntoScanner(canvas, { filename: fname, openAdvPopup: openPopup });
      canvas.width = 0; canvas.height = 0;
      return;
    }
    try {
      const img = await loadImageElementFromBlob(item);
      if (img && (img.naturalWidth || img.width) > 0) {
        loadImageIntoScanner(img, { filename: fname, openAdvPopup: openPopup });
        return;
      }
    } catch (_) {}

    // Dự phòng cuối bằng createImageBitmap
    if (typeof createImageBitmap === 'function') {
      const bmp = await createImageBitmap(item, { imageOrientation: 'from-image' });
      if (bmp && bmp.width > 0 && bmp.height > 0) {
        loadImageIntoScanner(bmp, { filename: fname, openAdvPopup: openPopup });
        if (bmp.close) bmp.close();
        return;
      }
      if (bmp && bmp.close) bmp.close();
    }
    throw new Error('Không giải mã được tệp ảnh này trên thiết bị. Hãy thử chụp ảnh dạng JPG/PNG.');
  }

  function formatShortFilename(name, maxLen = 44) {
    const s = String(name || '');
    if (s.length <= maxLen) return s;
    return s.slice(0, 24) + '...' + s.slice(-17);
  }

  function updateBatchBar() {
    const bar = $('batchBar');
    if (batchFiles.length > 1) {
      const fullName = batchFiles[batchIndex].name || '';
      const snap = batchCache[batchIndex];
      const tag = snap ? (snap.savedToHistory ? ' · ✓ Đã lưu' : ' · ✎ Đã giữ trạng thái') : '';
      bar.classList.add('show');
      const info = $('batchInfo');
      info.textContent = `Hàng đợi chấm: Tờ ${batchIndex + 1} / ${batchFiles.length} (${formatShortFilename(fullName)})${tag}`;
      info.title = fullName;
    } else bar.classList.remove('show');
  }

  async function goToBatchIndex(targetIdx, openPopup = false) {
    if (targetIdx < 0 || targetIdx >= batchFiles.length) return;
    // Bảo lưu toàn bộ chỉnh sửa & nắn thẳng của tờ hiện tại trước khi rời đi!
    saveBatchSnapshot(batchIndex, false);
    batchIndex = targetIdx;
    updateBatchBar();
    // Nếu tờ đích đã từng chấm/chỉnh trước đó -> khôi phục nguyên trạng 100%, không quay lại bước ban đầu!
    if (restoreBatchSnapshot(batchIndex)) {
      const wasPrefetch = Boolean(batchCache[batchIndex] && batchCache[batchIndex].prefetched);
      toast(wasPrefetch
        ? `⚡ Hiển thị tức thì Tờ ${batchIndex + 1}/${batchFiles.length} (đã đọc trước trong nền)!`
        : `Đã khôi phục nguyên trạng Tờ ${batchIndex + 1}/${batchFiles.length} (giữ nguyên điểm & ảnh đã nắn thẳng)!`);
      scheduleBackgroundPrefetch(batchIndex);
      return;
    }
    await loadFileIntoScanner(batchFiles[batchIndex], openPopup);
  }

  function initScanEvents() {
    initCanvasCornerDrag();
    $('btnStartCam').addEventListener('click', () => startCamera());
    $('btnStopCam').addEventListener('click', stopCamera);
    $('cameraSelect').addEventListener('change', () => startCamera($('cameraSelect').value));
    $('btnCaptureCam').addEventListener('click', captureFromAdvCameraAndGrade);

    // Camera 4 góc toàn màn hình (HKN-ScanTN)
    $('btnCloseAdvCam').addEventListener('click', stopCamera);
    attachHorizontalSwipeToClose($('advCamModal'), stopCamera, $('advCamSwipeHint'));
    attachHorizontalSwipeToClose($('advResultModal'), closeAdvResultModal, null);
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible' && $('advCamModal') && $('advCamModal').classList.contains('open')) {
        acquireScreenWakeLock();
        const v = $('advCamVideo');
        if (v && v.paused && camStream) v.play().catch(() => {});
      }
    });
    $('btnAdvCamSnap').addEventListener('click', captureFromAdvCameraAndGrade);
    $('chkAdvCamAuto').addEventListener('change', () => { state.autoCapture = $('chkAdvCamAuto').checked; persist(); });
    $('advCamSelect').addEventListener('change', () => startCamera($('advCamSelect').value));
    $('btnAdvCamSwitch').addEventListener('click', () => {
      if (camDeviceIds.length < 2) return;
      camDeviceIdx = (camDeviceIdx + 1) % camDeviceIds.length;
      startCamera(camDeviceIds[camDeviceIdx]);
    });
    $('btnAdvCamFlash').addEventListener('click', async () => {
      if (!camStream) return;
      const track = camStream.getVideoTracks()[0];
      if (!track || !track.applyConstraints) return;
      try {
        camTorchOn = !camTorchOn;
        await track.applyConstraints({ advanced: [{ torch: camTorchOn }] });
        $('btnAdvCamFlash').textContent = camTorchOn ? '⚡ Đang bật' : '⚡';
      } catch (_) {}
    });

    // Màn hình Xem nâng cao (Xanh dương HKN-ScanTN)
    $('btnOpenAdvResult').addEventListener('click', openAdvResultModal);
    $('btnAdvResBack').addEventListener('click', closeAdvResultModal);
    $('btnAdvResClose').addEventListener('click', closeAdvResultModal);
    $('btnAdvResEdit').addEventListener('click', () => {
      closeAdvResultModal();
      $('scanReviewWrap').scrollIntoView({ behavior: 'smooth', block: 'start' });
    });
    $('btnAdvResSave').addEventListener('click', async () => {
      await ensureAiOcrReadyBeforeSave();
      if (saveCurrentGradedPaper(false)) refreshAdvResultModalContent();
    });
    $('btnAdvResSaveAndNext').addEventListener('click', async () => {
      await ensureAiOcrReadyBeforeSave();
      if (saveCurrentGradedPaper(false)) {
        closeAdvResultModal();
        startCamera();
      }
    });
    $('btnAdvResScanNextTop').addEventListener('click', () => {
      closeAdvResultModal();
      startCamera();
    });

    $('btnAiReadHeader').addEventListener('click', () => runAiHeaderOcr(false));

    $('fileSheetInput').addEventListener('change', async (e) => {
      const inputEl = e.target;
      const rawFiles = Array.from(inputEl.files || []);
      if (!rawFiles.length) return;
      const queue = [];
      try {
        for (const f of rawFiles) {
          if (window.HKNPdf && window.HKNPdf.isPdfFile(f)) {
            toast(`Đang đọc tệp PDF "${f.name}"...`);
            const pages = await window.HKNPdf.extractPdfPagesAsItems(f, {
              targetMaxDim: isMobileDevice() ? 1680 : 1800,
              onProgress: (p, tot) => toast(`Đang tách PDF "${f.name}": Trang ${p}/${tot}...`)
            });
            queue.push(...pages);
          } else {
            queue.push(f);
          }
        }
        if (!queue.length) return;
        prefetchGeneration++; prefetchInProgress.clear(); batchFiles = queue; batchCache = new Array(queue.length).fill(null); batchIndex = 0; updateBatchBar();
        await loadFileIntoScanner(batchFiles[0], queue.length === 1);
        toast(queue.length > 1 ? `Đã nạp ${queue.length} trang phiếu vào hàng đợi!` : 'Đã nạp và chấm phiếu thành công!');
      } catch (err) {
        alert('Lỗi đọc tệp phiếu: ' + (err.message || err));
      } finally {
        inputEl.value = '';
      }
    });

    if ($('fileNativeCamInput')) {
      $('fileNativeCamInput').addEventListener('change', async (e) => {
        const inputEl = e.target;
        const f = inputEl.files && inputEl.files[0];
        if (!f) return;
        try {
          prefetchGeneration++; prefetchInProgress.clear();
          batchFiles = [f]; batchCache = [null]; batchIndex = 0; updateBatchBar();
          await loadFileIntoScanner(f, true);
          toast('✓ Đã chụp từ máy ảnh, tự nắn phẳng 4 góc & chấm xong!');
        } catch (err) {
          alert('Lỗi xử lý ảnh chụp từ máy ảnh: ' + (err.message || err));
        } finally {
          inputEl.value = '';
        }
      });
    }

    $('btnBatchPrev').addEventListener('click', async () => { if (batchIndex > 0) await goToBatchIndex(batchIndex - 1, false); });
    $('btnBatchNext').addEventListener('click', async () => { if (batchIndex < batchFiles.length - 1) await goToBatchIndex(batchIndex + 1, false); });
    $('btnBatchSaveNext').addEventListener('click', async () => {
      await ensureAiOcrReadyBeforeSave();
      if (saveCurrentGradedPaper(false) && batchIndex < batchFiles.length - 1) {
        await goToBatchIndex(batchIndex + 1, false);
      }
    });

    if ($('btnBatchAutoAll')) {
      $('btnBatchAutoAll').addEventListener('click', async () => {
        if (!batchFiles.length) return;
        const ex = getActiveExam();
        if (!ex || !ex.keys.length) { toast('Hãy nạp đáp án trước khi chấm tự động!'); return; }
        const remain = batchFiles.length - batchIndex;
        if (!confirm(`Tự động quét, tự căn X/Y, chạy AI đọc tên và lưu toàn bộ ${remain} tờ còn lại?`)) return;
        let okCnt = 0, skipped = 0;
        for (let i = batchIndex; i < batchFiles.length; i++) {
          batchIndex = i;
          updateBatchBar();
          if (!restoreBatchSnapshot(i)) {
            await loadFileIntoScanner(batchFiles[i], false);
          }
          await ensureAiOcrReadyBeforeSave(7000);
          if (state.autoAiOcr !== false && (!$('scanStudentName').value.trim() || !$('scanStudentId').value.trim())) {
            await runAiHeaderOcr(true, currentScanToken);
          }
          if (!$('btnSaveResult').disabled && saveCurrentGradedPaper(true)) okCnt++;
          else skipped++;
          await new Promise((r) => setTimeout(r, 60));
        }
        toast(`Hoàn tất chấm hàng loạt: đã lưu ${okCnt} bài${skipped ? `, bỏ qua ${skipped} bài thiếu mã đề` : ''}!`);
      });
    }

    if ($('btnToggleFlatView')) {
      $('btnToggleFlatView').addEventListener('click', () => {
        if (!hasLoadedImage) return;
        scanViewMode = scanViewMode === 'flat' ? 'orig' : 'flat';
        recomputeAndRenderGrade($('btnSaveResult').disabled);
        if (batchFiles.length) saveBatchSnapshot(batchIndex, false);
        toast(scanViewMode === 'flat' ? 'Đã chuyển sang ảnh nắn phẳng chuẩn 4 góc' : 'Đang xem ảnh gốc — Bạn có thể kéo 4 chấm xanh nếu cần tinh chỉnh');
      });
    }

    $('btnDemoSheet').addEventListener('click', () => {
      stopCamera();
      const ex = getActiveExam();
      if (!ex || !ex.keys.length) { toast('Hãy thêm ít nhất 1 mã đề đáp án ở thẻ "Đáp án & Mã đề" trước!'); return; }
      const tpl = window.HKNTemplates.getTemplateById(state, ex.templateId);
      const key = findKeyByCode(ex, $('scanExamCode').value) || ex.keys[0];
      const cl = getClassById(ex.classId) || state.classes[0];
      const stuList = (cl && cl.students.length) ? cl.students : [{ id: '00025001', name: 'Nguyễn Văn An' }];
      const student = stuList[ex.results.length % stuList.length];

      const bg = new Image();
      const srcUrl = resolveImgSrc(tpl.previewImg);
      // Không bật crossOrigin trên file:// để tránh lỗi không tải được ảnh cục bộ
      if (/^https?:/i.test(srcUrl) && location.protocol.startsWith('http') && !srcUrl.startsWith(location.origin)) {
        bg.crossOrigin = 'anonymous';
      }
      bg.onload = () => {
        const demoCanvas = window.HKNOMR.renderDemoFilledOnTemplate(bg, tpl, ex, key, student);
        prefetchGeneration++; prefetchInProgress.clear(); batchFiles = []; batchCache = []; updateBatchBar();
        loadImageIntoScanner(demoCanvas, { filename: `${student.id}_${student.name}.jpg`, openAdvPopup: true });
        toast(`Đã chấm thử trên mẫu ${tpl.name}: SBD ${student.id}, Mã đề ${key.code}!`);
      };
      attachImgFallback(bg, tpl.previewImg);
      bg.src = srcUrl;
    });

    $('btnRegrade').addEventListener('click', () => { runOMRGrading(false, false); toast('Đã nắn phẳng, tự căn X/Y và quét lại!'); });
    $('btnResetCorners').addEventListener('click', () => {
      if (!hasLoadedImage) return;
      const ex = getActiveExam(), tpl = window.HKNTemplates.getTemplateById(state, ex ? ex.templateId : 'tpl_bgd4');
      try {
        const id = sourceCanvas.getContext('2d', { willReadFrequently: true }).getImageData(0, 0, sourceCanvas.width, sourceCanvas.height);
        const det = window.HKNOMR.detectCornerMarkers(id, sourceCanvas.width, sourceCanvas.height, tpl);
        corners = det.corners; cornerMethod = det.method;
        scanViewMode = (det.method === '4-corners' || det.method === '3-corners-flex') ? 'flat' : 'orig';
      } catch (_) {}
      runOMRGrading(true, false);
    });
    $('btnRotateImg').addEventListener('click', rotateSourceImage90);

    $('scanExamCode').addEventListener('change', () => {
      $('scanManualCode').value = $('scanExamCode').value;
      if (hasLoadedImage) recomputeAndRenderGrade(false);
    });
    $('scanManualCode').addEventListener('input', () => {
      const ex = getActiveExam();
      const matched = findKeyByCode(ex, $('scanManualCode').value);
      if (matched) {
        $('scanExamCode').value = matched.code;
        $('scanCodeWarning').style.display = 'none';
        if (hasLoadedImage) recomputeAndRenderGrade(false);
      }
    });
    $('scanStudentId').addEventListener('input', () => {
      const ex = getActiveExam();
      const raw = $('scanStudentId').value.trim();
      let st = lookupStudentInExam(ex, raw);
      // Hỗ trợ gõ 4 số đuôi SBD (VD: 1024 -> tự khớp 25TQTUDHOA1024 & tên học viên!)
      if (!st && window.HKNAiOcr && raw.length >= 3) {
        const hit = window.HKNAiOcr.matchRosterBest(state, ex ? ex.classId : '', { studentId: raw });
        if (hit) st = hit;
      }
      if (st) {
        $('scanStudentName').value = st.name;
        const cl = state.classes.find((c) => c.students.some((x) => x.id === st.id));
        if (cl && $('scanStudentClass')) $('scanStudentClass').value = cl.name;
      }
      if (batchFiles.length) saveBatchSnapshot(batchIndex, false, true);
      if ($('advResultModal').classList.contains('open')) refreshAdvResultModalContent();
    });
    $('scanStudentName').addEventListener('input', () => {
      const ex = getActiveExam();
      const rawName = $('scanStudentName').value.trim();
      if (rawName.length >= 2 && window.HKNAiOcr && window.HKNAiOcr.matchStudentByName) {
        const hit = window.HKNAiOcr.matchStudentByName(state, ex ? ex.classId : '', rawName);
        if (hit && hit.confidence >= 0.90) {
          if (!$('scanStudentId').value.trim() || window.HKNAiOcr.removeDiacritics(rawName) === window.HKNAiOcr.removeDiacritics(hit.name)) {
            $('scanStudentId').value = hit.id;
            if ($('scanStudentClass') && !$('scanStudentClass').value.trim()) $('scanStudentClass').value = hit.className;
            if ($('headerOcrBadge')) {
              $('headerOcrBadge').textContent = `✓ Tự khớp Mã SV từ DS lớp: ${hit.name} (${hit.id})`;
              $('headerOcrBadge').className = 'header-ocr-badge ok';
            }
          }
        }
      }
      if (batchFiles.length) saveBatchSnapshot(batchIndex, false, true);
      if ($('advResultModal').classList.contains('open')) refreshAdvResultModalContent();
    });
    if ($('headerOcrBadge')) {
      $('headerOcrBadge').style.cursor = 'pointer';
      $('headerOcrBadge').addEventListener('click', () => {
        if (!state.geminiApiKey) {
          navigateTo('vSettings');
          setTimeout(() => { if ($('geminiApiKeyInput')) $('geminiApiKeyInput').focus(); }, 180);
        }
      });
    }
    if ($('scanHeaderStripImg')) {
      $('scanHeaderStripImg').addEventListener('click', () => {
        const src = $('scanHeaderStripImg').src;
        if (!src) return;
        $('infoModalTitle').textContent = '🔍 Phóng to phần đầu phiếu gốc (Họ tên · Mã SV · Lớp)';
        $('infoModalBody').innerHTML = `<div style="text-align:center"><img src="${src}" style="max-width:100%;border-radius:10px;border:1px solid var(--border)"></div>`;
        $('infoModal').classList.add('open');
      });
    }
    if ($('scanStudentClass')) $('scanStudentClass').addEventListener('input', () => { if (batchFiles.length) saveBatchSnapshot(batchIndex, false); });
    $('btnSaveResult').addEventListener('click', async () => {
      await ensureAiOcrReadyBeforeSave();
      saveCurrentGradedPaper(false);
    });
  }

  // ==========================================
  // 2C. LỊCH SỬ BẢNG ĐIỂM & THỐNG KÊ
  // ==========================================
  function renderResultsTable() {
    const ex = getActiveExam(), tbody = $('resultsTableBody');
    const q = ($('resultSearchInput').value || '').trim().toLowerCase(), fc = $('resultFilterCode').value;
    const list = ex ? window.HKNExporter.sortResultsAscending(ex.results) : [];
    const filtered = list.filter((r) => (!fc || r.examCode === fc) && (!q || String(r.studentId).toLowerCase().includes(q) || String(r.studentName).toLowerCase().includes(q) || String(r.examCode).toLowerCase().includes(q)));

    tbody.innerHTML = '';
    if (!filtered.length) {
      tbody.innerHTML = '<tr><td colspan="10" style="text-align:center;color:var(--text-muted);padding:24px">Chưa có bài chấm nào được lưu vào lịch sử.</td></tr>';
      return;
    }
    filtered.forEach((r, idx) => {
      const tr = document.createElement('tr');
      const chip = r.score >= 8 ? 'score-high' : (r.score >= 5 ? 'score-mid' : 'score-low');
      tr.innerHTML = `
        <td>${idx + 1}</td>
        <td><strong>${escHtml(r.studentId)}</strong></td>
        <td>${escHtml(r.studentName)}</td>
        <td>${escHtml(r.className || '')}</td>
        <td><span class="tab-count">${escHtml(r.examCode)}</span></td>
        <td>${r.p1Score ?? 0}</td>
        <td>${r.p2Score ?? 0}</td>
        <td>${r.p3Score ?? 0}</td>
        <td><span class="score-chip ${chip}">${Number(r.score || 0).toFixed(2)}</span></td>
        <td><div class="btn-group">
          ${r.gradedImage ? `<button class="btn btn-outline btn-sm" data-view="${r.uid}">🖼</button>` : ''}
          <button class="btn btn-danger btn-sm" data-del="${r.uid}">Xóa</button>
        </div></td>
      `;
      const vb = tr.querySelector('[data-view]');
      if (vb) vb.addEventListener('click', () => openGradedImageModal(r, ex.name));
      tr.querySelector('[data-del]').addEventListener('click', () => {
        if (!confirm(`Xóa bài của ${r.studentName} (${r.studentId})?`)) return;
        ex.results = ex.results.filter((x) => x.uid !== r.uid);
        persist(); renderResultsTable();
      });
      tbody.appendChild(tr);
    });
  }

  function renderStats() {
    const ex = getActiveExam(), res = ex ? ex.results : [], total = res.length;
    $('stTotal').textContent = total;
    if (!total) {
      $('stAvg').textContent = '0.00'; $('stMax').textContent = '0.00'; $('stPassRate').textContent = '0%';
      $('statsDistChart').innerHTML = '<p style="color:var(--text-muted)">Chưa có bài chấm nào.</p>';
      $('statsQuestionList').innerHTML = '<p style="color:var(--text-muted)">Chưa có dữ liệu.</p>';
      return;
    }
    const sum = res.reduce((a, r) => a + r.score, 0), maxS = Math.max(...res.map((r) => r.score)), pass = res.filter((r) => r.score >= 5).length;
    $('stAvg').textContent = (sum / total).toFixed(2);
    $('stMax').textContent = maxS.toFixed(2);
    $('stPassRate').textContent = Math.round((pass / total) * 100) + '%';

    const buckets = [
      { label: 'Giỏi (8.0 - 10)', count: res.filter((r) => r.score >= 8).length, color: '#1db964' },
      { label: 'Khá (6.5 - 7.99)', count: res.filter((r) => r.score >= 6.5 && r.score < 8).length, color: '#1a73e8' },
      { label: 'Trung bình (5.0 - 6.49)', count: res.filter((r) => r.score >= 5 && r.score < 6.5).length, color: '#d97706' },
      { label: 'Yếu / Kém (< 5.0)', count: res.filter((r) => r.score < 5).length, color: '#dc2626' }
    ];
    $('statsDistChart').innerHTML = buckets.map((b) => {
      const pct = Math.round((b.count / total) * 100);
      return `<div class="bar-row"><span>${b.label}</span><div class="bar-track"><div class="bar-fill" style="width:${pct}%;background:${b.color}"></div></div><strong>${b.count} (${pct}%)</strong></div>`;
    }).join('');

    let qHtml = '';
    for (let qi = 0; qi < ex.structure.p1Count; qi++) {
      let qt = 0, qr = 0;
      res.forEach((r) => {
        const k = findKeyByCode(ex, r.examCode);
        if (!k || !k.p1 || qi >= k.p1.length) return;
        qt++;
        if (r.answers && r.answers.p1 && r.answers.p1[qi] === k.p1[qi]) qr++;
      });
      if (!qt) continue;
      const pct = Math.round((qr / qt) * 100);
      const col = pct >= 70 ? '#1db964' : (pct >= 45 ? '#d97706' : '#dc2626');
      qHtml += `<div class="bar-row" style="grid-template-columns:72px 1fr 86px"><span>Câu ${String(qi + 1).padStart(2, '0')}</span><div class="bar-track"><div class="bar-fill" style="width:${pct}%;background:${col}"></div></div><span><b>${pct}%</b> (${qr}/${qt})</span></div>`;
    }
    $('statsQuestionList').innerHTML = qHtml || '<p style="color:var(--text-muted)">Không có câu Phần I.</p>';
  }

  // ==========================================
  // 3. PHIẾU TRẢ LỜI (4 MẪU CHUẨN + TẢI MẪU TỪ MÁY TÍNH & CĂN CHỈNH LIVE)
  // ==========================================
  function renderTemplatesView() {
    const grid = $('templateCardsGrid');
    grid.innerHTML = '';
    const all = window.HKNTemplates.getAllTemplates(state);

    all.forEach((tpl) => {
      const imgUrl = resolveImgSrc(tpl.previewImg);
      const pdfUrl = resolveImgSrc(tpl.pdfFile);
      const card = document.createElement('div');
      card.className = 'tpl-card';
      card.innerHTML = `
        <img src="${imgUrl}" alt="${escHtml(tpl.name)}" loading="eager" decoding="async">
        <div class="tpl-card-body">
          <div style="font-weight:800;font-size:0.95rem;color:var(--primary-dark)">${escHtml(tpl.name)} ${tpl.builtin ? '' : '<span class="tab-count">Tự tải</span>'}</div>
          <div style="font-size:0.78rem;color:var(--text-muted);flex:1">${escHtml(tpl.description)}</div>
          <div class="btn-group" style="margin-top:6px">
            <button class="btn btn-primary btn-sm" data-print>🖨 In A4</button>
            ${pdfUrl ? `<a class="btn btn-success btn-sm" href="${pdfUrl}" download="${escHtml(tpl.name)}.pdf">⬇ Tải PDF</a>` : ''}
            ${!tpl.builtin ? `<button class="btn btn-danger btn-sm" data-del>🗑 Xóa</button>` : ''}
          </div>
        </div>
      `;
      const imgEl = card.querySelector('img');
      attachImgFallback(imgEl, tpl.previewImg);

      imgEl.addEventListener('click', () => {
        $('infoModalTitle').textContent = `Xem mẫu: ${tpl.name}`;
        $('infoModalBody').innerHTML = `<div style="text-align:center"><img id="modalPreviewTplImg" src="${imgEl.currentSrc || imgUrl}" style="max-width:100%;border-radius:10px;border:1px solid var(--border)"><p style="margin-top:8px;font-size:0.84rem">${escHtml(tpl.description)}</p></div>`;
        attachImgFallback($('modalPreviewTplImg'), tpl.previewImg);
        $('infoModal').classList.add('open');
      });
      card.querySelector('[data-print]').addEventListener('click', () => {
        const pa = $('printArea');
        pa.innerHTML = `<img src="${imgEl.currentSrc || imgUrl}" alt="${escHtml(tpl.name)}">`;
        pa.style.display = 'flex';
        setTimeout(() => { window.print(); pa.style.display = 'none'; }, 150);
      });
      const delBtn = card.querySelector('[data-del]');
      if (delBtn) {
        delBtn.addEventListener('click', () => {
          if (!confirm(`Xóa mẫu phiếu tự tải "${tpl.name}"?`)) return;
          state.customTemplates = state.customTemplates.filter((c) => c.id !== tpl.id);
          persist(); renderTemplatesView();
          toast('Đã xóa mẫu phiếu tự tải');
        });
      }
      grid.appendChild(card);
    });
  }

  function buildCalibPreviewDef() {
    const cw = $('calibCanvas').width || 800, ch = $('calibCanvas').height || 1100;
    const relCorners = calibCorners ? calibCorners.map((p) => ({ x: p.x / cw, y: p.y / ch })) : [{ x: 0.05, y: 0.05 }, { x: 0.95, y: 0.05 }, { x: 0.95, y: 0.95 }, { x: 0.05, y: 0.95 }];
    const extra = calibAiAutoResult ? {
      detectedP1Blocks: calibAiAutoResult.detectedP1Blocks,
      detectedSbdCols: calibAiAutoResult.detectedSbdCols,
      detectedCodeCols: calibAiAutoResult.detectedCodeCols,
      detectedHeaderRows: calibAiAutoResult.detectedHeaderRows,
      hasSbdGrid: calibAiAutoResult.hasSbdGrid,
      bubbleR: calibAiAutoResult.bubbleR,
      aiAutoCalibrated: true
    } : {};
    return window.HKNTemplates.buildCustomTemplateDef(Object.assign({
      name: $('custTplName').value.trim() || 'Mẫu phiếu tự tải',
      previewDataUrl: calibDataUrl,
      maxP1: Number($('custP1Count').value) || 40,
      p1BlockCount: Number($('custP1Blocks').value) || 4,
      sbdDigits: Number($('custSbdDigits').value) || 0,
      defaultRelCorners: relCorners,
      p1Box: { x0: Number($('custP1X0').value), x1: Number($('custP1X1').value), y0: Number($('custP1Y0').value), y1: Number($('custP1Y1').value) },
      sbdBox: { x0: Number($('custSbdX0').value), x1: Number($('custSbdX1').value), y0: Number($('custHdrY0').value), y1: Number($('custHdrY1').value) },
      codeBox: { x0: Number($('custCodeX0').value), x1: Number($('custCodeX1').value), y0: Number($('custHdrY0').value), y1: Number($('custHdrY1').value) }
    }, extra));
  }

  function runAiAutoCalibOnEditor() {
    if (!calibImg || !calibCorners) return false;
    const auto = window.HKNOMR.autoCalibrateUploadedTemplate(calibImg, calibCorners);
    if (!auto) return false;
    calibAiAutoResult = auto;
    $('custP1Count').value = auto.maxP1;
    $('custP1Blocks').value = [1, 2, 4].includes(auto.p1BlockCount) ? String(auto.p1BlockCount) : '4';
    $('custSbdDigits').value = auto.sbdDigits;
    $('custP1X0').value = auto.p1Box.x0;
    $('custP1X1').value = auto.p1Box.x1;
    $('custP1Y0').value = auto.p1Box.y0;
    $('custP1Y1').value = auto.p1Box.y1;
    $('custSbdX0').value = auto.sbdBox.x0;
    $('custSbdX1').value = auto.sbdBox.x1;
    $('custCodeX0').value = auto.codeBox.x0;
    $('custCodeX1').value = auto.codeBox.x1;
    $('custHdrY0').value = auto.codeBox.y0;
    $('custHdrY1').value = auto.codeBox.y1;
    redrawCalibCanvas();
    return true;
  }

  function redrawCalibCanvas() {
    if (!calibImg || !calibCorners) return;
    const c = $('calibCanvas'), ctx = c.getContext('2d');
    ctx.clearRect(0, 0, c.width, c.height);
    ctx.drawImage(calibImg, 0, 0, c.width, c.height);

    const tpl = buildCalibPreviewDef();
    const Hmat = window.HKNOMR.computeHomography(calibCorners);
    const spanX = Math.hypot(calibCorners[1].x - calibCorners[0].x, calibCorners[1].y - calibCorners[0].y);
    const br = Math.max(4, tpl.bubbleR * spanX);
    const sr = Math.max(3, tpl.sbdR * spanX);

    ctx.save();
    ctx.strokeStyle = '#1a73e8'; ctx.lineWidth = 2; ctx.setLineDash([8, 5]);
    ctx.beginPath(); ctx.moveTo(calibCorners[0].x, calibCorners[0].y);
    for (let i = 1; i < 4; i++) ctx.lineTo(calibCorners[i].x, calibCorners[i].y);
    ctx.closePath(); ctx.stroke(); ctx.setLineDash([]);

    ctx.lineWidth = 1.6;
    ctx.strokeStyle = '#1a73e8';
    tpl.sbdCols.forEach((u) => tpl.headerRows.forEach((v) => {
      const pt = window.HKNOMR.projectPoint(Hmat, u, v);
      ctx.beginPath(); ctx.arc(pt.x, pt.y, sr, 0, Math.PI * 2); ctx.stroke();
    }));
    ctx.strokeStyle = '#d97706';
    tpl.codeCols4.forEach((u) => tpl.headerRows.forEach((v) => {
      const pt = window.HKNOMR.projectPoint(Hmat, u, v);
      ctx.beginPath(); ctx.arc(pt.x, pt.y, sr, 0, Math.PI * 2); ctx.stroke();
    }));

    ctx.strokeStyle = '#1db964'; ctx.lineWidth = 2;
    window.HKNTemplates.getPart1QuestionCoords(tpl, tpl.maxP1).forEach((q) => {
      q.bubbles.forEach((b) => {
        const pt = window.HKNOMR.projectPoint(Hmat, b.x, b.y);
        ctx.beginPath(); ctx.arc(pt.x, pt.y, br, 0, Math.PI * 2); ctx.stroke();
      });
    });

    const hr = Math.max(12, c.width * 0.018);
    calibCorners.forEach((pt, idx) => {
      ctx.beginPath(); ctx.arc(pt.x, pt.y, hr, 0, Math.PI * 2);
      ctx.fillStyle = '#1a73e8'; ctx.fill(); ctx.lineWidth = 2.5; ctx.strokeStyle = '#fff'; ctx.stroke();
      ctx.fillStyle = '#fff'; ctx.font = 'bold 13px sans-serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.fillText(String(idx + 1), pt.x, pt.y + 1);
    });
    ctx.restore();
  }

  function openCalibEditorFromImageSource(imgSource, filename) {
    const rawW = imgSource.naturalWidth || imgSource.width;
    const rawH = imgSource.naturalHeight || imgSource.height;
    const maxW = 920, sc = Math.min(1, maxW / rawW);
    const cw = Math.round(rawW * sc), ch = Math.round(rawH * sc);
    const tmp = document.createElement('canvas'); tmp.width = cw; tmp.height = ch;
    const tctx = tmp.getContext('2d', { willReadFrequently: true });
    tctx.fillStyle = '#ffffff'; tctx.fillRect(0, 0, cw, ch);
    tctx.drawImage(imgSource, 0, 0, cw, ch);
    calibDataUrl = tmp.toDataURL('image/jpeg', 0.82);
    calibImg = tmp;
    $('calibCanvas').width = cw; $('calibCanvas').height = ch;

    const id = tctx.getImageData(0, 0, cw, ch);
    const det = window.HKNOMR.detectCornerMarkers(id, cw, ch, null);
    calibCorners = det.corners;
    calibAiAutoResult = null;
    $('custTplName').value = String(filename || 'Mau_Phieu').replace(/\.[^.]+$/, '');
    $('customTplEditorCard').style.display = 'block';
    const aiOk = runAiAutoCalibOnEditor();
    if (!aiOk) redrawCalibCanvas();
    $('customTplEditorCard').scrollIntoView({ behavior: 'smooth' });
    toast(aiOk
      ? '🧠 AI đã tự khóa 4 góc & tự động căn chỉnh toàn bộ tọa độ X/Y khớp ô tròn — Bấm Lưu để dùng ngay!'
      : 'Đã nạp mẫu phiếu — Kéo 4 chấm xanh rồi bấm "🧠 AI Tự dò ô tròn & Căn X/Y"!');
  }

  function initCustomTemplateEvents() {
    $('fileCustomTplInput').addEventListener('change', async (e) => {
      const file = e.target.files[0]; e.target.value = '';
      if (!file) return;
      try {
        if (window.HKNPdf && window.HKNPdf.isPdfFile(file)) {
          toast(`Đang chuyển mẫu phiếu PDF "${file.name}" sang khung quét chuẩn...`);
          const { canvas } = await window.HKNPdf.renderPdfFirstPage(file, 1600);
          openCalibEditorFromImageSource(canvas, file.name);
          return;
        }
        const reader = new FileReader();
        reader.onload = (ev) => {
          const img = new Image();
          img.onload = () => openCalibEditorFromImageSource(img, file.name);
          img.onerror = () => alert('Không đọc được tệp ảnh này!');
          img.src = ev.target.result;
        };
        reader.readAsDataURL(file);
      } catch (err) {
        alert('Lỗi nạp mẫu phiếu: ' + (err.message || err));
      }
    });

    if ($('btnCalibAutoCorners')) {
      $('btnCalibAutoCorners').addEventListener('click', () => {
        if (!calibImg) return;
        const id = calibImg.getContext('2d', { willReadFrequently: true }).getImageData(0, 0, calibImg.width, calibImg.height);
        const det = window.HKNOMR.detectCornerMarkers(id, calibImg.width, calibImg.height, null);
        calibCorners = det.corners;
        redrawCalibCanvas();
        toast(det.method === '4-corners' ? 'Đã dò lại chuẩn 4 góc đen!' : 'Đã đặt lại khung góc — bạn có thể kéo chỉnh tay thêm.');
      });
    }

    if ($('btnCalibAiAutoGrid')) {
      $('btnCalibAiAutoGrid').addEventListener('click', () => {
        const ok = runAiAutoCalibOnEditor();
        toast(ok ? '🧠 AI đã tự căn chỉnh chính xác tọa độ X/Y trên phiếu!' : 'Không dò được đủ lưới ô tròn — hãy kiểm tra 4 góc xanh đã đặt đúng chưa.');
      });
    }
    ['custTplName', 'custP1Count', 'custP1Blocks', 'custSbdDigits', 'custP1X0', 'custP1X1', 'custP1Y0', 'custP1Y1', 'custSbdX0', 'custSbdX1', 'custHdrY0', 'custHdrY1', 'custCodeX0', 'custCodeX1'].forEach((id) => {
      const handler = () => { if (id !== 'custTplName') calibAiAutoResult = null; redrawCalibCanvas(); };
      $(id).addEventListener('input', handler);
      $(id).addEventListener('change', handler);
    });

    // Hỗ trợ kéo 4 góc bằng cả chuột & cảm ứng ngón tay trên điện thoại
    const cc = $('calibCanvas');
    const getPos = (ev) => {
      const r = cc.getBoundingClientRect();
      const cx = ev.touches ? ev.touches[0].clientX : ev.clientX, cy = ev.touches ? ev.touches[0].clientY : ev.clientY;
      return { x: ((cx - r.left) / r.width) * cc.width, y: ((cy - r.top) / r.height) * cc.height };
    };
    const onCalibDown = (ev) => {
      if (!calibCorners) return;
      const p = getPos(ev);
      const hitR = Math.max(30, cc.width * 0.045);
      calibDragIdx = calibCorners.findIndex((c) => Math.hypot(c.x - p.x, c.y - p.y) < hitR);
      if (calibDragIdx >= 0) ev.preventDefault();
    };
    const onCalibMove = (ev) => {
      if (calibDragIdx < 0) return;
      ev.preventDefault();
      const p = getPos(ev);
      calibCorners[calibDragIdx] = { x: Math.max(0, Math.min(cc.width, p.x)), y: Math.max(0, Math.min(cc.height, p.y)) };
      redrawCalibCanvas();
    };
    const onCalibUp = () => { calibDragIdx = -1; };

    cc.addEventListener('mousedown', onCalibDown); window.addEventListener('mousemove', onCalibMove); window.addEventListener('mouseup', onCalibUp);
    cc.addEventListener('touchstart', onCalibDown, { passive: false }); window.addEventListener('touchmove', onCalibMove, { passive: false }); window.addEventListener('touchend', onCalibUp);

    $('btnSaveCustomTpl').addEventListener('click', () => {
      const def = buildCalibPreviewDef();
      state.customTemplates.push(def);
      persist();
      $('customTplEditorCard').style.display = 'none';
      renderTemplatesView();
      toast(`Đã lưu bền vững mẫu phiếu "${def.name}" — Chọn ngay trong mục Kiểm tra → Tạo bài mới!`);
    });
    $('btnCancelCustomTpl').addEventListener('click', () => { $('customTplEditorCard').style.display = 'none'; });
  }

  // ==========================================
  // 4. LỚP HỌC, GALLERY, DỮ LIỆU, CÀI ĐẶT
  // ==========================================
  function renderClassesView() {
    const box = $('classListContainer'); box.innerHTML = '';
    state.classes.forEach((c) => {
      const d = document.createElement('div');
      d.className = 'list-card' + (c.id === activeClassId ? ' active' : '');
      d.innerHTML = `<div><div class="list-card-title">${escHtml(c.name)}</div><div class="list-card-meta">${c.students.length} học sinh / sinh viên</div></div><span style="font-size:0.8rem;font-weight:800;color:var(--primary)">${c.id === activeClassId ? '● Đang chọn' : 'Xem'}</span>`;
      d.addEventListener('click', () => { activeClassId = c.id; renderClassesView(); });
      box.appendChild(d);
    });
    const cl = getActiveClass(); if (!cl) return;
    $('classNameInput').value = cl.name;
    $('classBulkStudents').value = cl.students.map((s) => `${s.id}, ${s.name}`).join('\n');
    const tb = $('classStudentsTbody'); tb.innerHTML = '';
    if (!cl.students.length) { tb.innerHTML = '<tr><td colspan="3" style="text-align:center;color:var(--text-muted)">Chưa có danh sách.</td></tr>'; return; }
    cl.students.forEach((s, i) => { const tr = document.createElement('tr'); tr.innerHTML = `<td>${i + 1}</td><td><b>${escHtml(s.id)}</b></td><td>${escHtml(s.name)}</td>`; tb.appendChild(tr); });
  }

  function renderGalleryView() {
    const sel = $('galleryExamFilter'), prev = sel.value;
    sel.innerHTML = '<option value="">Tất cả bài kiểm tra</option>';
    state.exams.forEach((e) => { const o = document.createElement('option'); o.value = e.id; o.textContent = e.name; sel.appendChild(o); });
    if (prev && state.exams.some((e) => e.id === prev)) sel.value = prev;
    const fId = sel.value, cards = [];
    state.exams.forEach((ex) => { if (fId && ex.id !== fId) return; (ex.results || []).forEach((r) => { if (r.gradedImage) cards.push({ examName: ex.name, r }); }); });

    const grid = $('galleryGrid'); grid.innerHTML = '';
    if (!cards.length) { grid.innerHTML = '<div class="alert alert-info" style="grid-column:1/-1">Chưa có ảnh phiếu đã chấm nào. Bấm <b>Lưu vào Lịch sử</b> sau khi chấm để ảnh xuất hiện tại đây.</div>'; return; }
    cards.forEach(({ examName, r }) => {
      const card = document.createElement('div'); card.className = 'gallery-card';
      card.innerHTML = `
        <img src="${r.gradedImage}" alt="Phiếu ${escHtml(r.studentId)}">
        <div class="gallery-info">
          <div style="font-weight:800">${escHtml(r.studentId)} — ${escHtml(r.studentName)}</div>
          <div style="font-size:0.78rem;color:var(--text-muted);margin:2px 0 8px">Đề ${escHtml(r.examCode)} · <b>${Number(r.score || 0).toFixed(2)} đ</b></div>
          <div class="btn-group">
            <button class="btn btn-primary btn-sm" data-zoom>🔍 Xem lớn</button>
            <a class="btn btn-success btn-sm" href="${r.gradedImage}" download="HKN-ScanTN_${escHtml(r.studentId)}_De${escHtml(r.examCode)}.jpg">⬇ Tải ảnh</a>
          </div>
        </div>
      `;
      card.querySelector('img').addEventListener('click', () => openGradedImageModal(r, examName));
      card.querySelector('[data-zoom]').addEventListener('click', () => openGradedImageModal(r, examName));
      grid.appendChild(card);
    });
  }

  function openGradedImageModal(r, examName = '') {
    $('infoModalTitle').textContent = `Phiếu bài làm — ${r.studentId} (${r.studentName})`;
    $('infoModalBody').innerHTML = `
      <div style="text-align:center">
        <img src="${r.gradedImage}" style="max-width:100%;border-radius:10px;border:1px solid var(--border)">
        <p style="margin-top:10px;font-weight:700">Tổng điểm: ${Number(r.score || 0).toFixed(2)} · Mã đề ${escHtml(r.examCode)} (P1:${r.p1Score ?? 0} · P2:${r.p2Score ?? 0} · P3:${r.p3Score ?? 0})</p>
        ${examName ? `<p style="font-size:0.82rem;color:var(--text-muted)">${escHtml(examName)}</p>` : ''}
        <a class="btn btn-success btn-sm" style="margin-top:8px" href="${r.gradedImage}" download="HKN-ScanTN_${escHtml(r.studentId)}.jpg">⬇ Tải ảnh phiếu này</a>
      </div>
    `;
    $('infoModal').classList.add('open');
  }

  function openDonateModal() {
    $('infoModalTitle').textContent = '☕ Mời tác giả cafe — HKN-ScanTN';
    const qrBlock = state.donateQrDataUrl
      ? `<img src="${state.donateQrDataUrl}" style="max-width:260px;border-radius:12px;border:1px solid var(--border);margin:10px auto;display:block">`
      : `<div class="alert alert-info" style="text-align:left">Vào mục <b>⚙️ Cài đặt → ☕ Gắn ảnh QR cá nhân</b> để gắn ảnh mã QR ngân hàng / MoMo của bạn ngay tại đây!</div>`;
    $('infoModalBody').innerHTML = `<div style="text-align:center"><img src="./icon.png" style="width:72px;height:72px;border-radius:16px;margin-bottom:8px"><h3>HKN-ScanTN v${window.HKN_CONFIG.version}</h3><p style="color:var(--text-muted);font-size:0.88rem;margin:6px 0 12px">Phần mềm Quét &amp; Chấm thi Trắc nghiệm<br>Tác giả: <b>Huỳnh Khánh Nhi</b></p>${qrBlock}<p style="font-size:0.84rem;margin-top:10px"><a href="${window.HKN_CONFIG.repoUrl}" target="_blank" rel="noopener">github.com/huynhkhanhnhi/HKN-ScanTN</a></p></div>`;
    $('infoModal').classList.add('open');
  }

  function maskGeminiKey(k) {
    const s = String(k || '').trim();
    if (s.length <= 10) return s;
    return s.slice(0, 6) + '••••••' + s.slice(-4);
  }

  function updateGeminiKeyStatusIdle() {
    const el = $('geminiKeyTestStatus');
    if (!el) return;
    const k = String(state.geminiApiKey || '').trim();
    const rec = (window.HKNStorage && window.HKNStorage.loadDeviceApiKeyRecord) ? window.HKNStorage.loadDeviceApiKeyRecord() : null;
    if (k) {
      el.className = 'key-test-status ok';
      const mdlTxt = (rec && rec.key === k && rec.verifiedModel) ? ` · ${rec.verifiedModel}` : '';
      el.textContent = `✅ Đã tự động lưu vĩnh viễn trên máy này (${maskGeminiKey(k)}${mdlTxt}) — Các lần mở sau tự dùng, không cần nhập lại.`;
    } else {
      el.className = 'key-test-status';
      el.textContent = 'Chưa gắn Key — Dán mã vào ô trên sẽ tự động lưu vĩnh viễn trên máy này (hoặc để trống chạy OCR cục bộ).';
    }
  }

  function updateComputePoolBadge() {
    const el = $('computePoolStatus');
    if (!el || !window.HKNWorkerPool) return;
    const info = window.HKNWorkerPool.getInfo();
    const devTxt = info.isMobile ? 'Di động' : 'Máy tính';
    const baseTxt = `⚡ Xử lý song song (${devTxt}): ${info.workerCount} luồng CPU · Hàng đợi AI ${info.maxAiConcurrency} luồng`;
    el.textContent = baseTxt;
    window.HKNWorkerPool.requestPersistentStorageAndEstimate().then((st) => {
      if (!st) return;
      const quotaTxt = st.quotaMB ? ` · Bộ nhớ đệm: ${st.usageMB}MB / ${st.quotaMB}MB` : '';
      el.textContent = baseTxt + quotaTxt + (st.persisted ? ' (Bền vững ✓)' : '');
    }).catch(() => {});
  }

  function syncSettingsInputs() {
    updateComputePoolBadge();
    $('omrThreshold').value = state.threshold;
    $('omrThresholdVal').textContent = state.threshold.toFixed(2);
    if ($('chkAiTeacherMode')) $('chkAiTeacherMode').checked = state.aiTeacherMode !== false;
    if ($('chkAutoAiOcr')) $('chkAutoAiOcr').checked = state.autoAiOcr !== false;
    if ($('chkAdvResultPopup')) $('chkAdvResultPopup').checked = state.advResultPopup !== false;
    if ($('geminiApiKeyInput')) $('geminiApiKeyInput').value = state.geminiApiKey || '';
    updateGeminiKeyStatusIdle();
  }

  function initOtherEvents() {
    $('detailExamTemplateSelect').addEventListener('change', () => {
      const ex = getActiveExam(); if (!ex) return;
      ex.templateId = $('detailExamTemplateSelect').value;
      persist(); renderExamDetail();
      if (hasLoadedImage) runOMRGrading(true, false);
      toast('Đã đổi loại phiếu cho bài kiểm tra!');
    });
    if ($('detailExamSheetModeSelect')) {
      $('detailExamSheetModeSelect').addEventListener('change', () => {
        const ex = getActiveExam(); if (!ex) return;
        ex.sheetMode = $('detailExamSheetModeSelect').value === 'cut' ? 'cut' : 'full';
        persist(); renderExamDetail();
        if (hasLoadedImage) runOMRGrading(false, false);
        toast(ex.sheetMode === 'cut' ? 'Đã chuyển sang chế độ Phiếu cắt phách!' : 'Đã chuyển sang chế độ Phiếu đầy đủ (Mặc định)!');
      });
    }
    $('detailExamClassSelect').addEventListener('change', () => {
      const ex = getActiveExam(); if (!ex) return;
      ex.classId = $('detailExamClassSelect').value;
      persist(); renderExamDetail();
      toast('Đã cập nhật lớp liên kết!');
    });

    document.querySelectorAll('.sub-tab').forEach((b) => b.addEventListener('click', () => switchExamPane(b.dataset.pane)));

    $('resultSearchInput').addEventListener('input', renderResultsTable);
    $('resultFilterCode').addEventListener('change', renderResultsTable);
    $('btnExportExcel').addEventListener('click', () => { const ex = getActiveExam(); if (ex) window.HKNExporter.exportExcel(ex.results, ex.name); });
    $('btnExportCsv').addEventListener('click', () => { const ex = getActiveExam(); if (ex) window.HKNExporter.exportCsv(ex.results, ex.name); });
    $('btnClearResults').addEventListener('click', () => {
      const ex = getActiveExam(); if (!ex || !ex.results.length) return;
      if (!confirm('Xóa toàn bộ lịch sử bảng điểm của bài này?')) return;
      ex.results = []; persist(); renderResultsTable();
    });

    // Classes (Lưu song song IndexedDB + localStorage để điện thoại lưu vĩnh viễn 100%)
    const setClassSavedBadge = (msg) => {
      const el = $('classSaveStatus');
      if (el) el.textContent = msg;
    };
    const syncClassSelectors = () => {
        if ($('newExamClass')) populateClassSelect($('newExamClass'), $('newExamClass').value);
      if ($('detailExamClassSelect')) {
        const ex = getActiveExam();
        populateClassSelect($('detailExamClassSelect'), ex ? ex.classId : '');
      }
    };
    $('btnNewClass').addEventListener('click', async () => {
      const c = { id: 'cls_' + Date.now(), name: `Lớp mới ${state.classes.length + 1}`, students: [] };
      state.classes.push(c); activeClassId = c.id;
      await persist(); renderClassesView(); syncClassSelectors();
      setClassSavedBadge(`✓ Đã tạo "${c.name}" (${new Date().toLocaleTimeString('vi-VN')})`);
      toast(`Đã thêm ${c.name}`);
    });
    $('btnSaveClassName').addEventListener('click', async () => {
      const cl = getActiveClass(); if (!cl) return;
      cl.name = $('classNameInput').value.trim() || cl.name;
      await persist(); renderClassesView(); syncClassSelectors();
      setClassSavedBadge(`✓ Đã lưu tên lớp (${new Date().toLocaleTimeString('vi-VN')})`);
      toast(`Đã lưu tên lớp "${cl.name}"!`);
    });
    if ($('btnQuickAddStudent')) {
      $('btnQuickAddStudent').addEventListener('click', async () => {
        const cl = getActiveClass(); if (!cl) return;
        const sid = $('quickStuId').value.trim();
        const sname = $('quickStuName').value.trim();
        if (!sid || !sname) { toast('Nhập đủ SBD và Họ tên học sinh!'); return; }
        const idx = cl.students.findIndex((s) => String(s.id).trim().toLowerCase() === sid.toLowerCase());
        if (idx >= 0) cl.students[idx] = { id: sid, name: sname };
        else cl.students.push({ id: sid, name: sname });
        $('quickStuId').value = ''; $('quickStuName').value = '';
        await persist(); renderClassesView(); syncClassSelectors();
        setClassSavedBadge(`✓ Đã lưu ${cl.students.length} HV (${new Date().toLocaleTimeString('vi-VN')})`);
        toast(`Đã thêm ${sname} (${sid}) vào ${cl.name}!`);
      });
    }
    $('btnSaveClassStudents').addEventListener('click', async () => {
      const cl = getActiveClass(); if (!cl) return;
      const newName = $('classNameInput').value.trim();
      if (newName) cl.name = newName;
      const list = window.HKNImporters.parseStudentsText($('classBulkStudents').value);
      cl.students = list;
      await persist(); renderClassesView(); syncClassSelectors();
      setClassSavedBadge(`✓ Đã lưu ${list.length} HV lúc ${new Date().toLocaleTimeString('vi-VN')}`);
      toast(`Đã lưu bền vững ${list.length} học sinh cho lớp "${cl.name}"!`);
    });
    $('fileClassExcelInput').addEventListener('change', async (e) => {
      const f = e.target.files[0]; e.target.value = ''; if (!f) return;
      const cl = getActiveClass(); if (!cl) return;
      try {
        toast(`Đang đọc danh sách từ "${f.name}"...`);
        const list = await window.HKNImporters.importStudentsFile(f);
        if (!list.length) {
          alert(`Không tìm thấy danh sách học sinh trong "${f.name}". Hãy kiểm tra tệp có cột SBD/Mã SV và Họ tên (hoặc tải mẫu ở mục Mẫu file Excel).`);
          return;
        }
        const newName = $('classNameInput').value.trim();
        if (newName) cl.name = newName;
        cl.students = list;
        await persist(); renderClassesView(); syncClassSelectors();
        setClassSavedBadge(`✓ Đã nhập & lưu ${list.length} HV (${new Date().toLocaleTimeString('vi-VN')})`);
        toast(`Đã nhập & lưu bền vững ${list.length} học sinh từ ${f.name}!`);
      } catch (err) { alert('Lỗi nhập danh sách lớp: ' + (err.message || err)); }
    });
    $('btnDeleteClass').addEventListener('click', async () => {
      if (state.classes.length <= 1) { toast('Cần giữ lại ít nhất 1 lớp!'); return; }
      const cl = getActiveClass(); if (!confirm(`Xóa lớp "${cl.name}"?`)) return;
      state.classes = state.classes.filter((c) => c.id !== cl.id); activeClassId = state.classes[0].id;
      await persist(); renderClassesView(); syncClassSelectors();
      toast('Đã xóa lớp');
    });

    // Excel templates
    $('btnTplClassExcel').addEventListener('click', () => window.HKNExporter.downloadTemplateClass());
    $('btnTplMultiKeyExcel').addEventListener('click', () => window.HKNExporter.downloadTemplateMultiKey());
    $('btnTplSingleKeyExcel').addEventListener('click', () => window.HKNExporter.downloadTemplateSingleKey());

    // Share Data
    $('btnBackupAllJson').addEventListener('click', () => {
      const blob = new Blob([JSON.stringify(state, null, 2)], { type: 'application/json' });
      const u = URL.createObjectURL(blob), a = document.createElement('a');
      a.href = u; a.download = `HKN-ScanTN_Backup_${new Date().toISOString().slice(0, 10)}.json`; a.click(); URL.revokeObjectURL(u);
    });
    $('btnExportExamJson').addEventListener('click', () => {
      const ex = getActiveExam(); if (!ex) return;
      const blob = new Blob([JSON.stringify({ type: 'hkn_single_exam', version: window.HKN_CONFIG.version, exam: ex }, null, 2)], { type: 'application/json' });
      const u = URL.createObjectURL(blob), a = document.createElement('a');
      a.href = u; a.download = `HKN-ScanTN_BaiThi_${new Date().toISOString().slice(0, 10)}.json`; a.click(); URL.revokeObjectURL(u);
    });
    $('fileRestoreJson').addEventListener('change', (e) => {
      const f = e.target.files[0]; e.target.value = ''; if (!f) return;
      const r = new FileReader();
      r.onload = (ev) => {
        try {
          const p = JSON.parse(ev.target.result);
          if (p.type === 'hkn_single_exam' && p.exam) {
            const inc = window.HKNStorage.normalizeExam(p.exam); inc.id = 'exam_' + Date.now();
            state.exams.unshift(inc); activeExamId = inc.id; persist(); toast(`Đã nhận thêm bài "${inc.name}"!`);
          } else if (Array.isArray(p.exams)) {
            if (!confirm('Khôi phục toàn bộ sẽ thay thế dữ liệu hiện tại. Tiếp tục?')) return;
            const keepDeviceKey = String(state.geminiApiKey || (window.HKNStorage.loadDeviceApiKeyRecord && window.HKNStorage.loadDeviceApiKeyRecord().key) || '').trim();
            state = Object.assign(window.HKNStorage.createDefaultState(), p);
            if (!String(state.geminiApiKey || '').trim() && keepDeviceKey) {
              state.geminiApiKey = keepDeviceKey;
            }
            state.exams = state.exams.map(window.HKNStorage.normalizeExam);
            activeExamId = state.exams[0] ? state.exams[0].id : null;
            persist(); applyTheme(); syncSettingsInputs(); toast('Đã khôi phục dữ liệu (giữ nguyên API Key trên máy này)!');
          } else throw new Error('Sai định dạng tệp HKN-ScanTN');
        } catch (err) { alert(err.message || err); }
      };
      r.readAsText(f);
    });

    $('galleryExamFilter').addEventListener('change', renderGalleryView);
    $('omrThreshold').addEventListener('input', () => {
      state.threshold = Number($('omrThreshold').value);
      $('omrThresholdVal').textContent = state.threshold.toFixed(2);
      persist(); if (hasLoadedImage) runOMRGrading(false, false);
    });
    if ($('btnResetThreshold')) $('btnResetThreshold').addEventListener('click', () => {
      state.threshold = 0.19;
      $('omrThreshold').value = 0.19;
      $('omrThresholdVal').textContent = '0.19';
      persist();
      if (hasLoadedImage) runOMRGrading(false, false);
      toast('Đã đặt lại ngưỡng nhận diện ô tô đậm về chuẩn mặc định 0.19!');
    });
    if ($('chkAiTeacherMode')) $('chkAiTeacherMode').addEventListener('change', () => { state.aiTeacherMode = $('chkAiTeacherMode').checked; persist(); toast('Đã cập nhật chế độ AI tự chỉnh tọa độ X/Y!'); });
    if ($('chkAutoAiOcr')) $('chkAutoAiOcr').addEventListener('change', () => { state.autoAiOcr = $('chkAutoAiOcr').checked; persist(); toast('Đã cập nhật chế độ AI OCR đọc Tên/SBD/Lớp!'); });
    if ($('chkAdvResultPopup')) $('chkAdvResultPopup').addEventListener('change', () => { state.advResultPopup = $('chkAdvResultPopup').checked; persist(); toast('Đã cập nhật chế độ màn hình kết quả Xem nâng cao!'); });
    let keyAutoSaveTimer = 0;
    const commitApiKeyToDevice = (showToast = false, meta = {}) => {
      const inp = $('geminiApiKeyInput');
      if (!inp) return;
      const cleaned = inp.value.trim();
      if (inp.value !== cleaned) inp.value = cleaned;
      const changed = state.geminiApiKey !== cleaned;
      state.geminiApiKey = cleaned;
      if (window.HKNStorage && window.HKNStorage.saveDeviceApiKey) {
        window.HKNStorage.saveDeviceApiKey(cleaned, meta);
      }
      persist();
      updateGeminiKeyStatusIdle();
      if (showToast || changed) {
        toast(cleaned
          ? '✅ Đã tự động lưu vĩnh viễn API Key trên máy này — Lần sau mở tự dùng ngay!'
          : 'Đã xóa API Key khỏi máy — chuyển về chế độ OCR cục bộ.');
      }
    };

    if ($('geminiApiKeyInput')) {
      $('geminiApiKeyInput').addEventListener('input', () => {
        clearTimeout(keyAutoSaveTimer);
        keyAutoSaveTimer = setTimeout(() => commitApiKeyToDevice(false), 500);
      });
      $('geminiApiKeyInput').addEventListener('paste', () => {
        setTimeout(() => commitApiKeyToDevice(true), 60);
      });
      $('geminiApiKeyInput').addEventListener('blur', () => {
        clearTimeout(keyAutoSaveTimer);
        commitApiKeyToDevice(false);
      });
    }

    if ($('btnSaveGeminiKey')) $('btnSaveGeminiKey').addEventListener('click', () => {
      clearTimeout(keyAutoSaveTimer);
      commitApiKeyToDevice(true);
    });

    if ($('btnTestGeminiKey')) $('btnTestGeminiKey').addEventListener('click', async () => {
      const btn = $('btnTestGeminiKey');
      const statusEl = $('geminiKeyTestStatus');
      const keyVal = $('geminiApiKeyInput').value.trim();
      $('geminiApiKeyInput').value = keyVal;

      if (!window.HKNAiOcr || !window.HKNAiOcr.testGeminiApiKey) {
        toast('Không tìm thấy mô-đun kiểm tra Gemini API Key.');
        return;
      }

      btn.disabled = true;
      const origLabel = btn.textContent;
      btn.textContent = '⏳ Đang kiểm tra...';
      if (statusEl) {
        statusEl.className = 'key-test-status testing';
        statusEl.textContent = '⏳ Đang gửi yêu cầu kiểm tra kết nối tới Google Gemini AI...';
      }

      try {
        const res = await window.HKNAiOcr.testGeminiApiKey(keyVal);
        if (res.ok) {
          // Lưu vĩnh viễn 3 lớp ngay khi kiểm tra thành công (localStorage + IndexedDB + state)
          state.geminiApiKey = keyVal;
          if (window.HKNStorage && window.HKNStorage.saveDeviceApiKey) {
            window.HKNStorage.saveDeviceApiKey(keyVal, { verifiedModel: res.model || '', verifiedAt: Date.now() });
          }
          persist();
          if (statusEl) {
            statusEl.className = 'key-test-status ok';
            statusEl.textContent = res.message + ' (Đã lưu vĩnh viễn trên máy này)';
          }
          toast(`✓ Kết nối Gemini thành công (${res.model} · ${res.latencyMs}ms)!`);
        } else {
          if (statusEl) {
            statusEl.className = 'key-test-status err';
            statusEl.textContent = '✕ ' + res.message;
          }
          toast('Kiểm tra Key thất bại — xem chi tiết ngay bên dưới ô nhập Key.');
        }
      } catch (err) {
        if (statusEl) {
          statusEl.className = 'key-test-status err';
          statusEl.textContent = '✕ Lỗi khi kiểm tra kết nối: ' + (err.message || err);
        }
      } finally {
        btn.disabled = false;
        btn.textContent = origLabel;
      }
    });

    const toggleTheme = () => { state.theme = state.theme === 'dark' ? 'light' : 'dark'; persist(); applyTheme(); };
    $('btnThemeTop').addEventListener('click', toggleTheme);
    $('btnToggleThemeSettings').addEventListener('click', toggleTheme);

    $('fileCustomDonateQr').addEventListener('change', (e) => {
      const f = e.target.files[0]; e.target.value = ''; if (!f) return;
      const r = new FileReader();
      r.onload = (ev) => { state.donateQrDataUrl = ev.target.result; persist(); toast('Đã gắn ảnh QR cá nhân!'); };
      r.readAsDataURL(f);
    });

    $('btnCheckUpdate').addEventListener('click', async () => {
      toast('Đang kiểm tra bản mới từ GitHub...');
      try {
        const res = await fetch(window.HKN_CONFIG.releasesApiUrl);
        if (!res.ok) throw new Error();
        const rel = await res.json();
        const latest = String(rel.tag_name || '').replace(/^v/, '');
        if (latest && latest !== window.HKN_CONFIG.version) {
          if (confirm(`Có bản mới ${rel.tag_name}. Mở trang tải HKN-ScanTN.msi?`)) window.open(rel.html_url || window.HKN_CONFIG.msiDownloadUrl, '_blank');
        } else toast(`Bạn đang dùng bản mới nhất (v${window.HKN_CONFIG.version})!`);
      } catch (_) { toast('Chưa có bản phát hành trên GitHub Releases.'); }
    });

    if ($('btnClearCacheReload')) {
      $('btnClearCacheReload').addEventListener('click', async () => {
        if (!confirm('Làm mới bộ đệm trình duyệt để cập nhật bản mới & ảnh thư viện trên điện thoại? (Dữ liệu lớp học, đề thi và điểm số của bạn vẫn được giữ nguyên 100%)')) return;
        try {
          if ('caches' in window) {
            const keys = await caches.keys();
            await Promise.all(keys.map((k) => caches.delete(k)));
          }
          if ('serviceWorker' in navigator) {
            const regs = await navigator.serviceWorker.getRegistrations();
            await Promise.all(regs.map((r) => r.unregister()));
          }
        } catch (_) {}
        location.reload();
      });
    }

    $('btnHomeDonate').addEventListener('click', openDonateModal);
    $('btnDrawerDonate').addEventListener('click', () => { closeDrawer(); openDonateModal(); });
    $('btnCloseInfoModal').addEventListener('click', () => $('infoModal').classList.remove('open'));
    $('btnOkInfoModal').addEventListener('click', () => $('infoModal').classList.remove('open'));
  }

  document.addEventListener('DOMContentLoaded', () => {
    if (isInAppBrowser() && $('inAppBrowserBanner')) {
      $('inAppBrowserBanner').style.display = 'flex';
      if ($('btnCopyAppLinkInApp')) {
        $('btnCopyAppLinkInApp').addEventListener('click', () => {
          const url = location.href;
          if (navigator.clipboard && navigator.clipboard.writeText) {
            navigator.clipboard.writeText(url).then(() => toast('✓ Đã chép link! Hãy mở Safari / Chrome và dán để dùng Camera mượt nhất.')).catch(() => prompt('Sao chép đường link này mở bằng Safari / Chrome:', url));
          } else {
            prompt('Sao chép đường link này mở bằng Safari / Chrome:', url);
          }
        });
      }
      if ($('btnDismissInAppBanner')) {
        $('btnDismissInAppBanner').addEventListener('click', () => { $('inAppBrowserBanner').style.display = 'none'; });
      }
    }
    $('hdrVersion').textContent = window.HKN_CONFIG.version;
    $('drawerVer').textContent = window.HKN_CONFIG.version;
    $('aboutVersion').textContent = window.HKN_CONFIG.version;
    applyTheme(); updateHomeSummary();

    $('btnMenu').addEventListener('click', openDrawer);
    $('drawerOverlay').addEventListener('click', closeDrawer);
    $('btnBack').addEventListener('click', goBack);
    document.querySelectorAll('[data-nav]').forEach((el) => el.addEventListener('click', () => navigateTo(el.dataset.nav)));

    initCreateExamEvents();
    initKeyEvents();
    initScanEvents();
    initCustomTemplateEvents();
    initOtherEvents();

    window.addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); deferredInstallPrompt = e; $('btnInstallPwa').style.display = 'inline-flex'; });
    $('btnInstallPwa').addEventListener('click', async () => { if (!deferredInstallPrompt) return; deferredInstallPrompt.prompt(); await deferredInstallPrompt.userChoice; deferredInstallPrompt = null; $('btnInstallPwa').style.display = 'none'; });
    // Khôi phục dữ liệu bền vững & ảnh thư viện từ IndexedDB ngay khi mở app (sửa triệt để mất lớp/mất ảnh trên điện thoại)
    if (navigator.storage && navigator.storage.persist) {
      navigator.storage.persist().catch(() => {});
    }
    window.HKNStorage.hydrateStateAsync(state).then(({ state: hydrated, idbActive }) => {
      state = hydrated;
      if (!state.exams.some((e) => e.id === activeExamId)) activeExamId = state.exams[0] ? state.exams[0].id : null;
      if (!state.classes.some((c) => c.id === activeClassId)) activeClassId = state.classes[0] ? state.classes[0].id : null;
      applyTheme();
      updateHomeSummary();
      if ($('chkAutoCaptureCam')) $('chkAutoCaptureCam').checked = Boolean(state.autoCapture);
      if (currentView === 'vExams') renderExamsView();
      if (currentView === 'vExamDetail') renderExamDetail();
      if (currentView === 'vSheets') renderTemplatesView();
      if (currentView === 'vClasses') renderClassesView();
      if (currentView === 'vShareImages') renderGalleryView();
      if (idbActive && $('classSaveStatus')) $('classSaveStatus').textContent = '✓ Bộ nhớ bền vững IndexedDB (Đang bật)';
    }).catch(() => {});

    if ('serviceWorker' in navigator && location.protocol.startsWith('http')) {
      navigator.serviceWorker.register('./sw.js').then((reg) => {
        if (reg.update) reg.update().catch(() => {});
      }).catch(() => {});
    }
  });
})();
