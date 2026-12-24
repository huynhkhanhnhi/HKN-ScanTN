(function () {
  function sortResultsAscending(results) {
    return [...results].sort((a, b) =>
      String(a.studentId || '').localeCompare(String(b.studentId || ''), 'vi', { numeric: true })
    );
  }

  function exportExcel(results, examName = 'BangDiem') {
    if (!results.length) { alert('Chưa có bài chấm nào để xuất Excel!'); return; }
    const sorted = sortResultsAscending(results);
    const safeName = String(examName || 'BangDiem').replace(/[^\w\u00C0-\u1EF9\- ]+/g, '').trim().slice(0, 32) || 'BangDiem';
    if (typeof window.XLSX === 'undefined') { exportCsv(sorted, safeName); return; }

    const summaryRows = sorted.map((r, i) => ({
      'STT': i + 1, 'Số báo danh / Mã SV': r.studentId, 'Họ và tên': r.studentName, 'Lớp': r.className || '',
      'Mã đề': r.examCode, 'Đúng P.I': `${r.p1Correct ?? 0}/${r.p1Total ?? 0}`,
      'Điểm P.I': Number((r.p1Score ?? 0).toFixed(2)),
      'Điểm P.II': Number((r.p2Score ?? 0).toFixed(2)),
      'Điểm P.III': Number((r.p3Score ?? 0).toFixed(2)),
      'Tổng điểm': Number((r.score ?? 0).toFixed(2)), 'Thời gian chấm': r.gradedAt
    }));

    const detailRows = sorted.map((r, i) => {
      const row = { 'STT': i + 1, 'SBD': r.studentId, 'Họ và tên': r.studentName, 'Lớp': r.className || '', 'Mã đề': r.examCode, 'Tổng điểm': Number((r.score ?? 0).toFixed(2)) };
      ((r.answers && r.answers.p1) || []).forEach((a, qi) => { row[`I.${qi + 1}`] = a || '-'; });
      ((r.answers && r.answers.p2) || []).forEach((q, qi) => { row[`II.${qi + 1}`] = (q || []).map((x) => x || '-').join(''); });
      ((r.answers && r.answers.p3) || []).forEach((v, qi) => { row[`III.${qi + 1}`] = v || '-'; });
      return row;
    });

    const wb = window.XLSX.utils.book_new();
    const ws1 = window.XLSX.utils.json_to_sheet(summaryRows);
    ws1['!cols'] = [{ wch: 6 }, { wch: 18 }, { wch: 26 }, { wch: 16 }, { wch: 10 }, { wch: 11 }, { wch: 10 }, { wch: 10 }, { wch: 10 }, { wch: 12 }, { wch: 20 }];
    window.XLSX.utils.book_append_sheet(wb, ws1, 'Bang_Diem');
    window.XLSX.utils.book_append_sheet(wb, window.XLSX.utils.json_to_sheet(detailRows), 'Chi_Tiet_Bai_Lam');
    window.XLSX.writeFile(wb, `HKN-ScanTN_${safeName}_${new Date().toISOString().slice(0, 10)}.xlsx`);
  }

  function exportCsv(results, examName = 'BangDiem') {
    if (!results.length) { alert('Chưa có bài chấm nào!'); return; }
    const sorted = sortResultsAscending(results);
    const headers = ['STT', 'SBD / Mã SV', 'Họ và tên', 'Lớp', 'Mã đề', 'Điểm P.I', 'Điểm P.II', 'Điểm P.III', 'Tổng điểm', 'Thời gian chấm'];
    const esc = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
    const lines = [headers.map(esc).join(',')];
    sorted.forEach((r, i) => {
      lines.push([i + 1, r.studentId, r.studentName, r.className || '', r.examCode, (r.p1Score ?? 0).toFixed(2), (r.p2Score ?? 0).toFixed(2), (r.p3Score ?? 0).toFixed(2), (r.score ?? 0).toFixed(2), r.gradedAt].map(esc).join(','));
    });
    const blob = new Blob(['\uFEFF' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a'); a.href = url; a.download = `HKN-ScanTN_${examName}_${new Date().toISOString().slice(0, 10)}.csv`; a.click();
    URL.revokeObjectURL(url);
  }

  function downloadAoA(aoa, baseName, sheetName) {
    if (typeof window.XLSX !== 'undefined') {
      const wb = window.XLSX.utils.book_new();
      window.XLSX.utils.book_append_sheet(wb, window.XLSX.utils.aoa_to_sheet(aoa), sheetName);
      window.XLSX.writeFile(wb, `${baseName}.xlsx`);
    } else {
      const esc = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
      const blob = new Blob(['\uFEFF' + aoa.map((r) => r.map(esc).join(',')).join('\r\n')], { type: 'text/csv;charset=utf-8;' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a'); a.href = url; a.download = `${baseName}.csv`; a.click();
      URL.revokeObjectURL(url);
    }
  }

  function downloadTemplateClass() {
    downloadAoA([
      ['STT', 'Số báo danh / Mã SV', 'Họ và tên'],
      [1, '00025001', 'Nguyễn Văn An'], [2, '00025002', 'Trần Thị Bình'],
      [3, '00025003', 'Lê Hoàng Cường'], [4, '00025004', 'Phạm Minh Dũng'], [5, '00025005', 'Võ Thị Hoa']
    ], 'Mau_DanhSach_LopHoc', 'Danh_Sach_Lop');
  }

  function downloadTemplateMultiKey() {
    const opts = ['A', 'B', 'C', 'D'];
    const rows = [['Câu', '0001', '0002', '0003', '0004']];
    for (let i = 1; i <= 18; i++) rows.push([i, opts[(i - 1) % 4], opts[(4 - (i % 4)) % 4], opts[(i + 1) % 4], opts[(i + 2) % 4]]);
    rows.push(['Phần II (Đúng/Sai)', '', '', '', '']);
    rows.push([1, 'ĐSĐS', 'SĐSĐ', 'ĐĐSS', 'SSĐĐ'], [2, 'SĐĐS', 'ĐSSĐ', 'ĐSĐS', 'SĐĐS'], [3, 'ĐĐSS', 'SSĐĐ', 'SĐSĐ', 'ĐSĐS'], [4, 'SSĐĐ', 'ĐĐSS', 'ĐSSĐ', 'SĐSĐ']);
    rows.push(['Phần III (Điền số)', '', '', '', '']);
    rows.push([1, '12', '15', '12', '18'], [2, '-3,5', '-2,5', '-3,5', '4,5'], [3, '0,25', '0,5', '0,25', '0,75'], [4, '2026', '2026', '2025', '2026'], [5, '4,5', '6,5', '4,5', '3,2'], [6, '100', '120', '100', '90']);
    downloadAoA(rows, 'Mau_DapAn_BGD2025_NhieuMaDe', 'Dap_An_Nhieu_Ma_De');
  }

  function downloadTemplateSingleKey() {
    const opts = ['A', 'B', 'C', 'D'];
    const rows = [['HƯỚNG DẪN CHẤM — MÃ ĐỀ 0001'], ['Câu', 'Đáp án', 'Câu', 'Đáp án', 'Câu', 'Đáp án', 'Câu', 'Đáp án']];
    for (let r = 0; r < 10; r++) {
      const q1 = r + 1, q2 = r + 11, q3 = r + 21, q4 = r + 31;
      rows.push([q1, opts[(q1 - 1) % 4], q2, opts[(q2 - 1) % 4], q3, opts[(q3 - 1) % 4], q4, opts[(q4 - 1) % 4]]);
    }
    downloadAoA(rows, 'Mau_DapAn_40Cau_0001', 'MaDe_0001');
  }

  function renderKeyQR(canvas, examKey) {
    const p1 = (examKey.p1 || []).join('');
    const p2 = (examKey.p2 || []).map((q) => (q || []).join('')).join(',');
    const p3 = (examKey.p3 || []).join(';');
    const payload = (p2 || p3) ? `HKN3|${examKey.code}|${p1}|${p2}|${p3}` : `HKN|${examKey.code}|10|${p1}`;
    if (typeof window.QRCode !== 'undefined' && window.QRCode.toCanvas) {
      window.QRCode.toCanvas(canvas, payload, { width: 190, margin: 1 }, (err) => { if (err) console.error(err); });
    } else {
      canvas.width = 190; canvas.height = 190;
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = '#f8fafc'; ctx.fillRect(0, 0, 190, 190);
      ctx.fillStyle = '#64748b'; ctx.font = '13px sans-serif'; ctx.textAlign = 'center';
      ctx.fillText('Cần mạng để hiển thị QR', 95, 95);
    }
    return payload;
  }

  window.HKNExporter = { sortResultsAscending, exportExcel, exportCsv, downloadTemplateClass, downloadTemplateMultiKey, downloadTemplateSingleKey, renderKeyQR };
})();
