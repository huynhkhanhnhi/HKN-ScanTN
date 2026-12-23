(function () {
  const $ = (id) => document.getElementById(id);
  const OPTIONS = ['A', 'B', 'C', 'D'];
  const SUB_LABELS = ['a)', 'b)', 'c)', 'd)'];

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

  // Hàng đợi nhiều ảnh phiếu
  let batchFiles = [];
  let batchIndex = 0;

  // Camera OMR & QR
  let camStream = null;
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

  function persist() {
    window.HKNStorage.saveState(state);
    updateHomeSummary();
    const ex = getActiveExam();
    if (ex) {
      $('cntKeys').textContent = ex.keys.length;
      $('cntResults').textContent = ex.results.length;
    }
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
      v.srcObject = qrCamStream; await v.play();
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
  function resetScannerState() {
    hasLoadedImage = false; corners = null; lastAnalysis = null;
    currentStudentAns = { p1: [], p2: [], p3: [] };
    batchFiles = []; batchIndex = 0;
    $('batchBar').classList.remove('show');
    $('scanCanvas').style.display = 'none';
    $('stagePlaceholder').style.display = 'block';
    $('btnRegrade').disabled = true; $('btnResetCorners').disabled = true;
    $('btnRotateImg').disabled = true; $('btnSaveResult').disabled = true;
    $('omrDetectStrip').innerHTML = '';
    $('scanCodeWarning').style.display = 'none'; $('scanReviewWarning').style.display = 'none';
    $('resScore').textContent = '--';
    $('resP1Info').textContent = '0/0 (0đ)'; $('resP2Info').textContent = '0đ'; $('resP3Info').textContent = '0đ';
    $('scanReviewWrap').innerHTML = '';
    $('scanManualCode').value = '';
  }

  function loadImageIntoScanner(imgSource) {
    const ex = getActiveExam();
    const tpl = window.HKNTemplates.getTemplateById(state, ex ? ex.templateId : 'tpl_bgd4');
    const maxDim = 1500;
    const rawW = imgSource.naturalWidth || imgSource.videoWidth || imgSource.width;
    const rawH = imgSource.naturalHeight || imgSource.videoHeight || imgSource.height;
    const sc = Math.min(1, maxDim / Math.max(rawW, rawH));

    sourceCanvas.width = Math.round(rawW * sc);
    sourceCanvas.height = Math.round(rawH * sc);
    const sctx = sourceCanvas.getContext('2d', { willReadFrequently: true });
    sctx.drawImage(imgSource, 0, 0, sourceCanvas.width, sourceCanvas.height);

    const scanCanvas = $('scanCanvas');
    scanCanvas.width = sourceCanvas.width; scanCanvas.height = sourceCanvas.height;
    scanCanvas.style.display = 'block';
    $('cameraVideo').style.display = 'none';
    $('camGuideOverlay').classList.remove('show');
    $('stagePlaceholder').style.display = 'none';

    hasLoadedImage = true;
    $('btnRegrade').disabled = false; $('btnResetCorners').disabled = false; $('btnRotateImg').disabled = false;

    const id = sctx.getImageData(0, 0, sourceCanvas.width, sourceCanvas.height);
    const det = window.HKNOMR.detectCornerMarkers(id, sourceCanvas.width, sourceCanvas.height, tpl);
    corners = det.corners; cornerMethod = det.method;
    runOMRGrading(true);
  }

  function rotateSourceImage90() {
    if (!hasLoadedImage) return;
    const ex = getActiveExam(), tpl = window.HKNTemplates.getTemplateById(state, ex ? ex.templateId : 'tpl_bgd4');
    const tmp = document.createElement('canvas');
    tmp.width = sourceCanvas.height; tmp.height = sourceCanvas.width;
    const tctx = tmp.getContext('2d');
    tctx.translate(tmp.width / 2, tmp.height / 2);
    tctx.rotate(Math.PI / 2);
    tctx.drawImage(sourceCanvas, -sourceCanvas.width / 2, -sourceCanvas.height / 2);

    sourceCanvas.width = tmp.width; sourceCanvas.height = tmp.height;
    sourceCanvas.getContext('2d').drawImage(tmp, 0, 0);
    $('scanCanvas').width = sourceCanvas.width; $('scanCanvas').height = sourceCanvas.height;
    const id = sourceCanvas.getContext('2d', { willReadFrequently: true }).getImageData(0, 0, sourceCanvas.width, sourceCanvas.height);
    const det = window.HKNOMR.detectCornerMarkers(id, sourceCanvas.width, sourceCanvas.height, tpl);
    corners = det.corners; cornerMethod = det.method;
    runOMRGrading(true);
    toast('Đã xoay ảnh 90° và quét lại!');
  }

  function runOMRGrading(autoApplyHeader = false) {
    const ex = getActiveExam();
    const warnEl = $('scanCodeWarning');
    if (!ex || !ex.keys.length) {
      warnEl.style.display = 'flex';
      warnEl.textContent = '⚠️ Chưa có mã đề đáp án nào! Vui lòng vào tab "🔑 Đáp án & Mã đề" để nạp đáp án trước.';
      $('btnSaveResult').disabled = true;
      return;
    }
    if (!hasLoadedImage || !corners) return;

    const tpl = window.HKNTemplates.getTemplateById(state, ex.templateId);
    const id = sourceCanvas.getContext('2d', { willReadFrequently: true }).getImageData(0, 0, sourceCanvas.width, sourceCanvas.height);
    const analysis = window.HKNOMR.analyzeSheet(id, sourceCanvas.width, sourceCanvas.height, corners, tpl, ex.structure, ex.codeDigits, state.threshold);

    let codeMismatch = '';
    if (autoApplyHeader && analysis.detectedExamCode) {
      const matched = findKeyByCode(ex, analysis.detectedExamCode);
      if (matched) {
        $('scanExamCode').value = matched.code;
        $('scanManualCode').value = matched.code;
      } else if (analysis.codeComplete) {
        $('scanManualCode').value = analysis.detectedExamCode;
        codeMismatch = `⚠️ Phiếu tô Mã đề "${analysis.detectedExamCode}" chưa có trong danh sách đáp án! Hãy nạp đáp án Mã đề ${analysis.detectedExamCode} hoặc chọn/gõ lại mã đề đúng.`;
      }
    }

    if (autoApplyHeader && analysis.detectedSbd) {
      $('scanStudentId').value = analysis.detectedSbd;
      const st = lookupStudentInExam(ex, analysis.detectedSbd);
      $('scanStudentName').value = st ? st.name : '';
    }

    lastAnalysis = analysis;
    currentStudentAns = {
      p1: [...analysis.p1],
      p2: analysis.p2.map((q) => [...q]),
      p3: [...analysis.p3]
    };

    const methodMap = {
      '4-corners': '<span class="detect-pill ok">✓ Đúng 4 góc đen</span>',
      '3-corners-flex': '<span class="detect-pill ok">✓ Linh hoạt 3 góc (tự nội suy góc 4)</span>',
      'paper-flex': '<span class="detect-pill warn">⚠ Chế độ linh hoạt khung giấy (kéo 4 chấm nếu lệch)</span>',
      'manual-adjust': '<span class="detect-pill warn">⚠ Kéo 4 chấm xanh vào 4 góc phiếu</span>'
    };
    const sbdPill = analysis.detectedSbd
      ? `<span class="detect-pill ok">SBD: ${escHtml(analysis.detectedSbd)}</span>`
      : '<span class="detect-pill warn">SBD: Chưa tô (nhập tay)</span>';
    const codePill = analysis.detectedExamCode
      ? (findKeyByCode(ex, analysis.detectedExamCode)
        ? `<span class="detect-pill ok">Mã đề: ${escHtml(analysis.detectedExamCode)} (Khớp)</span>`
        : `<span class="detect-pill err">Mã đề: ${escHtml(analysis.detectedExamCode)} (Chưa có đáp án)</span>`)
      : '<span class="detect-pill warn">Mã đề: Chọn / Gõ tay</span>';

    $('omrDetectStrip').innerHTML = (methodMap[cornerMethod] || '') + sbdPill + codePill;

    if (codeMismatch) {
      warnEl.style.display = 'flex'; warnEl.textContent = codeMismatch;
      recomputeAndRenderGrade(true);
    } else {
      warnEl.style.display = 'none';
      recomputeAndRenderGrade(false);
    }
  }

  function recomputeAndRenderGrade(lockSave = false) {
    const ex = getActiveExam();
    const key = findKeyByCode(ex, $('scanExamCode').value);
    if (!ex || !key) { $('btnSaveResult').disabled = true; return; }
    ensureKeyLength(key, ex.structure);

    const g = window.HKNStorage.gradeSubmission(ex.structure, key, currentStudentAns);
    $('resScore').textContent = g.totalScore.toFixed(2);
    $('resP1Info').textContent = `${g.p1Correct}/${g.p1Total} (${g.p1Score}đ)`;
    $('resP2Info').textContent = `${g.p2Score}đ`;
    $('resP3Info').textContent = `${g.p3Score}đ`;
    $('btnSaveResult').disabled = lockSave;

    // Rà soát các câu có 2 ô tô (đã ưu tiên ô đậm nhất) hoặc bỏ trống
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
      window.HKNOMR.drawOverlay($('scanCanvas').getContext('2d'), sourceCanvas, corners, lastAnalysis, currentStudentAns, key, g, true);
    }

    // Dựng lưới rà soát & sửa tay đủ 3 phần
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
        });
        g3.appendChild(f);
      }
      wrap.appendChild(g3);
    }
  }

  function saveCurrentGradedPaper() {
    const ex = getActiveExam();
    const key = findKeyByCode(ex, $('scanExamCode').value);
    if (!ex || !key) { toast('Chưa chọn đúng Mã đề có đáp án!'); return false; }

    const studentId = $('scanStudentId').value.trim() || `SV${String(ex.results.length + 1).padStart(4, '0')}`;
    const matched = lookupStudentInExam(ex, studentId);
    const studentName = $('scanStudentName').value.trim() || (matched ? matched.name : '(Chưa nhập tên)');
    const g = window.HKNStorage.gradeSubmission(ex.structure, key, currentStudentAns);

    let gradedImage = '';
    if (hasLoadedImage && corners) {
      const fullClean = document.createElement('canvas');
      fullClean.width = sourceCanvas.width; fullClean.height = sourceCanvas.height;
      window.HKNOMR.drawOverlay(fullClean.getContext('2d'), sourceCanvas, corners, lastAnalysis, currentStudentAns, key, g, false);
      const sc = Math.min(1, 740 / fullClean.width);
      const small = document.createElement('canvas');
      small.width = Math.round(fullClean.width * sc); small.height = Math.round(fullClean.height * sc);
      small.getContext('2d').drawImage(fullClean, 0, 0, small.width, small.height);
      gradedImage = small.toDataURL('image/jpeg', 0.74);
    }

    const record = {
      uid: Date.now() + '_' + Math.random().toString(36).slice(2, 6),
      studentId, studentName, examCode: key.code,
      p1Correct: g.p1Correct, p1Total: g.p1Total, p1Score: g.p1Score,
      p2Score: g.p2Score, p3Score: g.p3Score, score: g.totalScore,
      answers: JSON.parse(JSON.stringify(currentStudentAns)),
      gradedImage,
      gradedAt: new Date().toLocaleString('vi-VN')
    };

    const dupIdx = ex.results.findIndex((r) => r.studentId === studentId);
    if (dupIdx !== -1) {
      if (confirm(`SBD ${studentId} (${studentName}) đã có trong lịch sử (${ex.results[dupIdx].score.toFixed(2)}đ). OK để CẬP NHẬT điểm mới (${g.totalScore.toFixed(2)}đ)?`)) {
        ex.results[dupIdx] = record;
      } else ex.results.push(record);
    } else ex.results.push(record);

    persist();
    renderExamDetail();
    toast(`Đã lưu lịch sử: ${studentName} (${studentId}) · Mã đề ${key.code} · ${g.totalScore.toFixed(2)} điểm!`);
    return true;
  }

  // Kéo chỉnh 4 góc tay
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
      const pt = getPos(ev);
      const hitR = Math.max(28, canvas.width * 0.038);
      draggingCorner = corners.findIndex((c) => Math.hypot(c.x - pt.x, c.y - pt.y) <= hitR);
      if (draggingCorner !== -1) ev.preventDefault();
    };
    const onMove = (ev) => {
      if (draggingCorner === -1 || !corners) return;
      ev.preventDefault();
      const pt = getPos(ev);
      corners[draggingCorner] = { x: Math.max(0, Math.min(canvas.width, pt.x)), y: Math.max(0, Math.min(canvas.height, pt.y)) };
      const ex = getActiveExam(), key = findKeyByCode(ex, $('scanExamCode').value);
      window.HKNOMR.drawOverlay(canvas.getContext('2d'), sourceCanvas, corners, lastAnalysis, currentStudentAns, key, null, true);
    };
    const onUp = () => { if (draggingCorner !== -1) { draggingCorner = -1; runOMRGrading(true); } };

    canvas.addEventListener('mousedown', onDown); window.addEventListener('mousemove', onMove); window.addEventListener('mouseup', onUp);
    canvas.addEventListener('touchstart', onDown, { passive: false }); window.addEventListener('touchmove', onMove, { passive: false }); window.addEventListener('touchend', onUp);
  }

  async function populateCameraList(activeId = '') {
    if (!navigator.mediaDevices || !navigator.mediaDevices.enumerateDevices) return;
    const cams = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === 'videoinput');
    const sel = $('cameraSelect'); sel.innerHTML = '';
    cams.forEach((d, i) => { const o = document.createElement('option'); o.value = d.deviceId; o.textContent = d.label || `Camera ${i + 1}`; sel.appendChild(o); });
    if (activeId) sel.value = activeId;
    sel.style.display = cams.length > 1 ? 'inline-block' : 'none';
  }

  async function startCamera(deviceId = '') {
    stopCamera();
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      alert(location.protocol === 'file:'
        ? 'Trình duyệt khóa Camera khi mở file cục bộ (file://).\nHãy mở bản Web trên GitHub Pages (https://huynhkhanhnhi.github.io/HKN-ScanTN/) hoặc cài tệp HKN-ScanTN.msi để dùng Camera trực tiếp 100%!'
        : 'Thiết bị không hỗ trợ Camera.');
      return;
    }
    try {
      const vc = deviceId ? { deviceId: { exact: deviceId }, width: { ideal: 1920 }, height: { ideal: 1080 } } : { facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1080 } };
      camStream = await navigator.mediaDevices.getUserMedia({ video: vc, audio: false });
      const v = $('cameraVideo'); v.srcObject = camStream; await v.play();
      v.style.display = 'block'; $('camGuideOverlay').classList.add('show');
      $('scanCanvas').style.display = 'none'; $('stagePlaceholder').style.display = 'none';
      $('btnCaptureCam').style.display = 'inline-flex'; $('btnStopCam').style.display = 'inline-flex';
      const track = camStream.getVideoTracks()[0];
      await populateCameraList(track && track.getSettings ? track.getSettings().deviceId : deviceId);
      toast('Camera đã bật — Đưa phiếu vào khung rồi bấm 📸 Chụp & Chấm');
    } catch (err) { alert('Không mở được Camera: ' + (err.message || 'Vui lòng cấp quyền Máy ảnh')); }
  }

  function stopCamera() {
    if (camStream) { camStream.getTracks().forEach((t) => t.stop()); camStream = null; }
    $('cameraVideo').style.display = 'none'; $('camGuideOverlay').classList.remove('show');
    $('cameraSelect').style.display = 'none'; $('btnCaptureCam').style.display = 'none'; $('btnStopCam').style.display = 'none';
    if (!hasLoadedImage) $('stagePlaceholder').style.display = 'block';
  }

  async function loadFileIntoScanner(file) {
    stopCamera();
    try {
      if (typeof createImageBitmap === 'function') {
        const bmp = await createImageBitmap(file, { imageOrientation: 'from-image' });
        loadImageIntoScanner(bmp);
        if (bmp.close) bmp.close();
        return;
      }
    } catch (_) {}
    const img = new Image(), url = URL.createObjectURL(file);
    img.onload = () => { URL.revokeObjectURL(url); loadImageIntoScanner(img); };
    img.src = url;
  }

  function updateBatchBar() {
    const bar = $('batchBar');
    if (batchFiles.length > 1) {
      bar.classList.add('show');
      $('batchInfo').textContent = `Chấm hàng loạt: Tờ ${batchIndex + 1} / ${batchFiles.length} (${batchFiles[batchIndex].name})`;
    } else bar.classList.remove('show');
  }

  function initScanEvents() {
    initCanvasCornerDrag();
    $('btnStartCam').addEventListener('click', () => startCamera());
    $('btnStopCam').addEventListener('click', stopCamera);
    $('cameraSelect').addEventListener('change', () => startCamera($('cameraSelect').value));
    $('btnCaptureCam').addEventListener('click', () => {
      const v = $('cameraVideo'); if (!v.videoWidth) return;
      loadImageIntoScanner(v); stopCamera();
      toast('Đã chụp và chấm tự động xong!');
    });

    $('fileSheetInput').addEventListener('change', async (e) => {
      const files = Array.from(e.target.files || []); e.target.value = '';
      if (!files.length) return;
      batchFiles = files; batchIndex = 0; updateBatchBar();
      await loadFileIntoScanner(batchFiles[0]);
      toast(files.length > 1 ? `Đã nạp ${files.length} ảnh phiếu vào hàng đợi!` : 'Đã chấm ảnh phiếu xong!');
    });

    $('btnBatchPrev').addEventListener('click', async () => { if (batchIndex > 0) { batchIndex--; updateBatchBar(); await loadFileIntoScanner(batchFiles[batchIndex]); } });
    $('btnBatchNext').addEventListener('click', async () => { if (batchIndex < batchFiles.length - 1) { batchIndex++; updateBatchBar(); await loadFileIntoScanner(batchFiles[batchIndex]); } });
    $('btnBatchSaveNext').addEventListener('click', async () => {
      if (saveCurrentGradedPaper() && batchIndex < batchFiles.length - 1) {
        batchIndex++; updateBatchBar(); await loadFileIntoScanner(batchFiles[batchIndex]);
      }
    });

    // Chấm thử phiếu mẫu ngay trên nền thật của chính mẫu phiếu PDF đã chọn!
    $('btnDemoSheet').addEventListener('click', () => {
      stopCamera();
      const ex = getActiveExam();
      if (!ex || !ex.keys.length) { toast('Hãy thêm ít nhất 1 mã đề trước!'); return; }
      const tpl = window.HKNTemplates.getTemplateById(state, ex.templateId);
      const key = findKeyByCode(ex, $('scanExamCode').value) || ex.keys[0];
      const cl = getClassById(ex.classId) || state.classes[0];
      const stuList = (cl && cl.students.length) ? cl.students : [{ id: '00025001', name: 'Nguyễn Văn An' }];
      const student = stuList[ex.results.length % stuList.length];

      const bg = new Image();
      bg.onload = () => {
        const demoCanvas = window.HKNOMR.renderDemoFilledOnTemplate(bg, tpl, ex, key, student);
        batchFiles = []; updateBatchBar();
        loadImageIntoScanner(demoCanvas);
        toast(`Đã chấm thử trên mẫu ${tpl.name}: SBD ${student.id}, Mã đề ${key.code} (Câu 3 kiểm chứng ưu tiên ô đậm, Câu 5 bỏ trống)!`);
      };
      bg.onerror = () => toast('Không tải được ảnh nền mẫu phiếu. Hãy mở đúng thư mục HKN-ScanTN có thư mục templates/.');
      bg.src = tpl.previewImg;
    });

    $('btnRegrade').addEventListener('click', () => { runOMRGrading(false); toast('Đã quét lại từ 4 góc!'); });
    $('btnResetCorners').addEventListener('click', () => {
      if (!hasLoadedImage) return;
      const ex = getActiveExam(), tpl = window.HKNTemplates.getTemplateById(state, ex ? ex.templateId : 'tpl_bgd4');
      const id = sourceCanvas.getContext('2d', { willReadFrequently: true }).getImageData(0, 0, sourceCanvas.width, sourceCanvas.height);
      const det = window.HKNOMR.detectCornerMarkers(id, sourceCanvas.width, sourceCanvas.height, tpl);
      corners = det.corners; cornerMethod = det.method; runOMRGrading(true);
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
      const st = lookupStudentInExam(getActiveExam(), $('scanStudentId').value);
      if (st) $('scanStudentName').value = st.name;
    });
    $('btnSaveResult').addEventListener('click', saveCurrentGradedPaper);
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
      tbody.innerHTML = '<tr><td colspan="9" style="text-align:center;color:var(--text-muted);padding:24px">Chưa có bài chấm nào được lưu vào lịch sử.</td></tr>';
      return;
    }
    filtered.forEach((r, idx) => {
      const tr = document.createElement('tr');
      const chip = r.score >= 8 ? 'score-high' : (r.score >= 5 ? 'score-mid' : 'score-low');
      tr.innerHTML = `
        <td>${idx + 1}</td>
        <td><strong>${escHtml(r.studentId)}</strong></td>
        <td>${escHtml(r.studentName)}</td>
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
      const card = document.createElement('div');
      card.className = 'tpl-card';
      card.innerHTML = `
        <img src="${tpl.previewImg}" alt="${escHtml(tpl.name)}">
        <div class="tpl-card-body">
          <div style="font-weight:800;font-size:0.95rem;color:var(--primary-dark)">${escHtml(tpl.name)} ${tpl.builtin ? '' : '<span class="tab-count">Tự tải</span>'}</div>
          <div style="font-size:0.78rem;color:var(--text-muted);flex:1">${escHtml(tpl.description)}</div>
          <div class="btn-group" style="margin-top:6px">
            <button class="btn btn-primary btn-sm" data-print>🖨 In A4</button>
            ${tpl.pdfFile ? `<a class="btn btn-success btn-sm" href="${encodeURI(tpl.pdfFile)}" download="${escHtml(tpl.name)}.pdf">⬇ Tải PDF</a>` : ''}
            ${!tpl.builtin ? `<button class="btn btn-danger btn-sm" data-del>🗑 Xóa</button>` : ''}
          </div>
        </div>
      `;
      card.querySelector('img').addEventListener('click', () => {
        $('infoModalTitle').textContent = `Xem mẫu: ${tpl.name}`;
        $('infoModalBody').innerHTML = `<div style="text-align:center"><img src="${tpl.previewImg}" style="max-width:100%;border-radius:10px;border:1px solid var(--border)"><p style="margin-top:8px;font-size:0.84rem">${escHtml(tpl.description)}</p></div>`;
        $('infoModal').classList.add('open');
      });
      card.querySelector('[data-print]').addEventListener('click', () => {
        const pa = $('printArea');
        pa.innerHTML = `<img src="${tpl.previewImg}" alt="${escHtml(tpl.name)}">`;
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
    return window.HKNTemplates.buildCustomTemplateDef({
      name: $('custTplName').value.trim() || 'Mẫu phiếu tự tải',
      previewDataUrl: calibDataUrl,
      maxP1: Number($('custP1Count').value) || 40,
      p1BlockCount: Number($('custP1Blocks').value) || 2,
      sbdDigits: Number($('custSbdDigits').value) || 6,
      defaultRelCorners: relCorners,
      p1Box: { x0: Number($('custP1X0').value), x1: Number($('custP1X1').value), y0: Number($('custP1Y0').value), y1: Number($('custP1Y1').value) },
      sbdBox: { x0: Number($('custSbdX0').value), x1: Number($('custSbdX1').value), y0: Number($('custHdrY0').value), y1: Number($('custHdrY1').value) },
      codeBox: { x0: Number($('custCodeX0').value), x1: Number($('custCodeX1').value), y0: Number($('custHdrY0').value), y1: Number($('custHdrY1').value) }
    });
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

    // Vẽ ô SBD (xanh dương) & Mã đề (cam)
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

    // Vẽ ô Phần I (xanh lá)
    ctx.strokeStyle = '#1db964'; ctx.lineWidth = 2;
    window.HKNTemplates.getPart1QuestionCoords(tpl, tpl.maxP1).forEach((q) => {
      q.bubbles.forEach((b) => {
        const pt = window.HKNOMR.projectPoint(Hmat, b.x, b.y);
        ctx.beginPath(); ctx.arc(pt.x, pt.y, br, 0, Math.PI * 2); ctx.stroke();
      });
    });

    // 4 tay nắm góc
    const hr = Math.max(11, c.width * 0.017);
    calibCorners.forEach((pt, idx) => {
      ctx.beginPath(); ctx.arc(pt.x, pt.y, hr, 0, Math.PI * 2);
      ctx.fillStyle = '#1a73e8'; ctx.fill(); ctx.lineWidth = 2.5; ctx.strokeStyle = '#fff'; ctx.stroke();
      ctx.fillStyle = '#fff'; ctx.font = 'bold 13px sans-serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.fillText(String(idx + 1), pt.x, pt.y + 1);
    });
    ctx.restore();
  }

  function initCustomTemplateEvents() {
    $('fileCustomTplInput').addEventListener('change', (e) => {
      const file = e.target.files[0]; e.target.value = '';
      if (!file) return;
      const reader = new FileReader();
      reader.onload = (ev) => {
        const img = new Image();
        img.onload = () => {
          const maxW = 860, sc = Math.min(1, maxW / img.width);
          const cw = Math.round(img.width * sc), ch = Math.round(img.height * sc);
          const tmp = document.createElement('canvas'); tmp.width = cw; tmp.height = ch;
          tmp.getContext('2d').drawImage(img, 0, 0, cw, ch);
          calibDataUrl = tmp.toDataURL('image/jpeg', 0.80);
          calibImg = tmp;
          $('calibCanvas').width = cw; $('calibCanvas').height = ch;

          const id = tmp.getContext('2d', { willReadFrequently: true }).getImageData(0, 0, cw, ch);
          const det = window.HKNOMR.detectCornerMarkers(id, cw, ch, null);
          calibCorners = det.corners;
          $('custTplName').value = file.name.replace(/\.[^.]+$/, '');
          $('customTplEditorCard').style.display = 'block';
          redrawCalibCanvas();
          $('customTplEditorCard').scrollIntoView({ behavior: 'smooth' });
          toast('Đã nạp mẫu phiếu từ máy tính — Hãy căn chỉnh 4 góc và các thông số khớp vòng tròn xanh rồi bấm Lưu!');
        };
        img.src = ev.target.result;
      };
      reader.readAsDataURL(file);
    });

    ['custTplName', 'custP1Count', 'custP1Blocks', 'custSbdDigits', 'custP1X0', 'custP1X1', 'custP1Y0', 'custP1Y1', 'custSbdX0', 'custSbdX1', 'custHdrY0', 'custHdrY1', 'custCodeX0', 'custCodeX1'].forEach((id) => {
      $(id).addEventListener('input', redrawCalibCanvas);
      $(id).addEventListener('change', redrawCalibCanvas);
    });

    const cc = $('calibCanvas');
    const getPos = (ev) => {
      const r = cc.getBoundingClientRect();
      const cx = ev.touches ? ev.touches[0].clientX : ev.clientX, cy = ev.touches ? ev.touches[0].clientY : ev.clientY;
      return { x: ((cx - r.left) / r.width) * cc.width, y: ((cy - r.top) / r.height) * cc.height };
    };
    cc.addEventListener('mousedown', (ev) => { if (!calibCorners) return; const p = getPos(ev); calibDragIdx = calibCorners.findIndex((c) => Math.hypot(c.x - p.x, c.y - p.y) < 30); });
    window.addEventListener('mousemove', (ev) => { if (calibDragIdx < 0) return; const p = getPos(ev); calibCorners[calibDragIdx] = { x: Math.max(0, Math.min(cc.width, p.x)), y: Math.max(0, Math.min(cc.height, p.y)) }; redrawCalibCanvas(); });
    window.addEventListener('mouseup', () => { calibDragIdx = -1; });

    $('btnSaveCustomTpl').addEventListener('click', () => {
      const def = buildCalibPreviewDef();
      state.customTemplates.push(def);
      persist();
      $('customTplEditorCard').style.display = 'none';
      renderTemplatesView();
      toast(`Đã lưu mẫu phiếu "${def.name}" — Bạn có thể chọn ngay mẫu này trong mục Kiểm tra → Tạo bài mới!`);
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
    $('infoModalBody').innerHTML = `<div style="text-align:center"><img src="icon.png" style="width:72px;height:72px;border-radius:16px;margin-bottom:8px"><h3>HKN-ScanTN v${window.HKN_CONFIG.version}</h3><p style="color:var(--text-muted);font-size:0.88rem;margin:6px 0 12px">Phần mềm Quét &amp; Chấm thi Trắc nghiệm<br>Tác giả: <b>Huỳnh Khánh Nhi</b></p>${qrBlock}<p style="font-size:0.84rem;margin-top:10px"><a href="${window.HKN_CONFIG.repoUrl}" target="_blank" rel="noopener">github.com/huynhkhanhnhi/HKN-ScanTN</a></p></div>`;
    $('infoModal').classList.add('open');
  }

  function syncSettingsInputs() {
    $('omrThreshold').value = state.threshold;
    $('omrThresholdVal').textContent = state.threshold.toFixed(2);
  }

  function initOtherEvents() {
    $('detailExamTemplateSelect').addEventListener('change', () => {
      const ex = getActiveExam(); if (!ex) return;
      ex.templateId = $('detailExamTemplateSelect').value;
      persist(); renderExamDetail();
      if (hasLoadedImage) runOMRGrading(true);
      toast('Đã đổi loại phiếu cho bài kiểm tra!');
    });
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

    // Classes
    $('btnNewClass').addEventListener('click', () => { const c = { id: 'cls_' + Date.now(), name: `Lớp mới ${state.classes.length + 1}`, students: [] }; state.classes.push(c); activeClassId = c.id; persist(); renderClassesView(); });
    $('btnSaveClassName').addEventListener('click', () => { const cl = getActiveClass(); if (!cl) return; cl.name = $('classNameInput').value.trim() || cl.name; persist(); renderClassesView(); toast('Đã lưu tên lớp'); });
    $('btnSaveClassStudents').addEventListener('click', () => {
      const cl = getActiveClass(); if (!cl) return;
      const list = [];
      $('classBulkStudents').value.split(/\r?\n/).map((l) => l.trim()).filter(Boolean).forEach((line) => {
        const p = line.split(/[\t,;]+/).map((x) => x.trim());
        if (p.length >= 2) list.push({ id: p[0], name: p.slice(1).join(' ') });
      });
      cl.students = list; persist(); renderClassesView(); toast(`Đã lưu ${list.length} học sinh!`);
    });
    $('fileClassExcelInput').addEventListener('change', async (e) => {
      const f = e.target.files[0]; e.target.value = ''; if (!f) return;
      const cl = getActiveClass(); if (!cl) return;
      try {
        const list = await window.HKNImporters.importStudentsFile(f);
        if (!list.length) { toast('Không đọc được danh sách học sinh!'); return; }
        cl.students = list; persist(); renderClassesView(); toast(`Đã nhập ${list.length} học sinh từ ${f.name}!`);
      } catch (err) { alert(err.message || err); }
    });
    $('btnDeleteClass').addEventListener('click', () => {
      if (state.classes.length <= 1) { toast('Cần giữ lại ít nhất 1 lớp!'); return; }
      const cl = getActiveClass(); if (!confirm(`Xóa lớp "${cl.name}"?`)) return;
      state.classes = state.classes.filter((c) => c.id !== cl.id); activeClassId = state.classes[0].id; persist(); renderClassesView();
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
            state = Object.assign(window.HKNStorage.createDefaultState(), p);
            state.exams = state.exams.map(window.HKNStorage.normalizeExam);
            activeExamId = state.exams[0] ? state.exams[0].id : null;
            persist(); applyTheme(); toast('Đã khôi phục dữ liệu!');
          } else throw new Error('Sai định dạng tệp HKN-ScanTN');
        } catch (err) { alert(err.message || err); }
      };
      r.readAsText(f);
    });

    $('galleryExamFilter').addEventListener('change', renderGalleryView);
    $('omrThreshold').addEventListener('input', () => {
      state.threshold = Number($('omrThreshold').value);
      $('omrThresholdVal').textContent = state.threshold.toFixed(2);
      persist(); if (hasLoadedImage) runOMRGrading(false);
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

    $('btnHomeDonate').addEventListener('click', openDonateModal);
    $('btnDrawerDonate').addEventListener('click', () => { closeDrawer(); openDonateModal(); });
    $('btnCloseInfoModal').addEventListener('click', () => $('infoModal').classList.remove('open'));
    $('btnOkInfoModal').addEventListener('click', () => $('infoModal').classList.remove('open'));
  }

  document.addEventListener('DOMContentLoaded', () => {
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
    if ('serviceWorker' in navigator && location.protocol.startsWith('http')) navigator.serviceWorker.register('./sw.js').catch(() => {});
  });
})();
