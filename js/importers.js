(function () {
  const VALID_OPTS = ['A', 'B', 'C', 'D'];

  async function inflateRawBytes(compressed) {
    if (typeof DecompressionStream === 'undefined') {
      throw new Error('Trình duyệt không hỗ trợ DecompressionStream.');
    }
    const ds = new DecompressionStream('deflate-raw');
    const w = ds.writable.getWriter();
    w.write(compressed);
    w.close();
    return new Uint8Array(await new Response(ds.readable).arrayBuffer());
  }

  async function unzipEntries(arrayBuffer) {
    const bytes = new Uint8Array(arrayBuffer);
    const dv = new DataView(arrayBuffer);
    const len = bytes.length;
    let eocdOffset = -1;
    for (let i = len - 22; i >= Math.max(0, len - 65557); i--) {
      if (dv.getUint32(i, true) === 0x06054b50) { eocdOffset = i; break; }
    }
    if (eocdOffset < 0) throw new Error('Tệp không đúng định dạng nén ZIP chuẩn (.docx / .xlsx).');

    const total = dv.getUint16(eocdOffset + 10, true);
    let ptr = dv.getUint32(eocdOffset + 16, true);
    const dec = new TextDecoder('utf-8');
    const entries = new Map();

    for (let i = 0; i < total; i++) {
      if (ptr + 46 > len || dv.getUint32(ptr, true) !== 0x02014b50) break;
      const method = dv.getUint16(ptr + 10, true);
      const compSize = dv.getUint32(ptr + 20, true);
      const nameLen = dv.getUint16(ptr + 28, true);
      const extraLen = dv.getUint16(ptr + 30, true);
      const commentLen = dv.getUint16(ptr + 32, true);
      const lhOff = dv.getUint32(ptr + 42, true);
      const name = dec.decode(bytes.subarray(ptr + 46, ptr + 46 + nameLen));
      ptr += 46 + nameLen + extraLen + commentLen;
      if (name.endsWith('/')) continue;

      const lhNameLen = dv.getUint16(lhOff + 26, true);
      const lhExtraLen = dv.getUint16(lhOff + 28, true);
      const start = lhOff + 30 + lhNameLen + lhExtraLen;
      const slice = bytes.subarray(start, start + compSize);
      if (method === 0) entries.set(name, slice);
      else if (method === 8) entries.set(name, await inflateRawBytes(slice));
    }
    return entries;
  }

  function normalizeExamCode(raw) {
    return String(raw || '').trim()
      .replace(/^(mã\s*đề|ma\s*de|đề\s*số|de\s*so|đề|de|mđ|md|code)\s*[:#\-.\s]*/i, '')
      .replace(/[^\w\-]/g, '').trim();
  }

  function extractCodeFromHeading(text) {
    const s = String(text || '').trim();
    if (!s) return '';
    const m1 = s.match(/(?:mã\s*đề|ma\s*de|đề\s*số|de\s*so|đề\s*thi|mđ|md|đề|de|code)\s*(?:số|so|thi)?\s*[:#\-.\s]*([A-Za-z0-9_-]{2,12})/i);
    if (m1) {
      const c = m1[1].trim();
      if (!/^(thi|kiem|tra|trac|nghiem|mon|hoc|phan|dap|an|huong|dan|cham|cuong)$/i.test(c)) return c;
    }
    const m2 = s.match(/^([0-9]{3,6})$/);
    return m2 ? m2[1] : '';
  }

  function extractCodeFromFilename(filename) {
    const base = String(filename || '').replace(/\.[^.]+$/, '');
    const m1 = base.match(/(?:mã\s*đề|ma\s*de|made|md|de|đề)[_\-\s]*([0-9]{2,6})/i);
    if (m1) return m1[1];
    const m2 = base.match(/(?:^|[_\-\s])(0\d{2,4}|\d{3,4})(?:$|[_\-\s])/);
    if (m2 && !/^20(2\d|3\d)$/.test(m2[1])) return m2[1];
    return '';
  }

  function singleAnswerLetter(cell) {
    const s = String(cell || '').trim().toUpperCase();
    if (/^[ABCD]$/.test(s)) return s;
    const m = s.match(/^[\(\[]?\s*([ABCD])\s*[\)\].:]?$/);
    return m ? m[1] : '';
  }

  function parseQuestionNum(cell) {
    const s = String(cell || '').trim();
    const m = s.match(/^(?:câu|cau|c\.?|#)?\s*(\d{1,3})\s*[\.\):\-]?$/i);
    if (!m) return 0;
    const n = parseInt(m[1], 10);
    return n >= 1 && n <= 200 ? n : 0;
  }

  function parseP2Quad(raw) {
    const s = String(raw || '').toUpperCase().replace(/[^ĐDTS]/g, '').replace(/D|T/g, 'Đ');
    return s.length === 4 ? s.split('') : null;
  }

  function extractNumberedP1(text) {
    const map = new Map();
    const re = /(?:^|[\s,;|\/\\])(?:câu|cau)?\s*(\d{1,3})\s*(?:[\.\):\-\s=]+|(?=[ABCD](?:$|[\s,;|\/\\])))([ABCD])(?=$|[\s,;|\/\\\.\)])/gi;
    let m;
    while ((m = re.exec(String(text || ''))) !== null) {
      const q = parseInt(m[1], 10);
      if (q >= 1 && q <= 200) map.set(q, m[2].toUpperCase());
    }
    return map;
  }

  function mapToArray(map) {
    if (!map || map.size === 0) return [];
    const maxQ = Math.max(...map.keys());
    const arr = [];
    for (let i = 1; i <= maxQ; i++) arr.push(map.get(i) || '');
    return arr;
  }

  function parseQrAnswerPayload(rawText, fallbackCode = '', filenameHint = '') {
    const text = String(rawText || '').replace(/\r\n/g, '\n').trim();
    if (!text) return null;
    const fileCode = extractCodeFromFilename(filenameHint);

    if (/^HKN3\|/i.test(text)) {
      const parts = text.split('|');
      const code = normalizeExamCode(parts[1]);
      const p1 = (parts[2] || '').toUpperCase().replace(/[^ABCD]/g, '').split('');
      const p2 = (parts[3] || '').split(',').map((g) => parseP2Quad(g)).filter(Boolean);
      const p3 = (parts[4] || '').split(';').map((x) => x.trim()).filter((x) => x !== '');
      if (p1.length || p2.length || p3.length) {
        return { code: code || fallbackCode || fileCode || '', codeDetected: Boolean(code), p1, p2, p3, format: 'HKN3-QR', rawText: text };
      }
    }

    if (/^HKN\|/i.test(text)) {
      const parts = text.split('|');
      if (parts.length >= 4) {
        const code = normalizeExamCode(parts[1]);
        const p1 = parts.slice(3).join('').toUpperCase().replace(/[^ABCD]/g, '').split('');
        if (p1.length >= 4) {
          return { code: code || fallbackCode || fileCode || '', codeDetected: Boolean(code), p1, p2: [], p3: [], format: 'HKN-QR', rawText: text };
        }
      }
    }

    if (text.startsWith('{')) {
      try {
        const obj = JSON.parse(text);
        if (obj && typeof obj === 'object') {
          const code = normalizeExamCode(obj.code ?? obj.made ?? obj.ma_de ?? obj.maDe ?? obj.de ?? '');
          const rawP1 = obj.p1 ?? obj.answers ?? obj.dapan ?? obj.key ?? '';
          const p1 = Array.isArray(rawP1) ? rawP1.map((x) => singleAnswerLetter(x)).filter(Boolean) : String(rawP1).toUpperCase().replace(/[^ABCD]/g, '').split('');
          const p2 = Array.isArray(obj.p2) ? obj.p2 : [];
          const p3 = Array.isArray(obj.p3) ? obj.p3 : [];
          if (p1.length || p2.length || p3.length) {
            return { code: code || fallbackCode || fileCode || '', codeDetected: Boolean(code), p1, p2, p3, format: 'JSON-QR', rawText: text };
          }
        }
      } catch (_) {}
    }

    let detectedCode = '';
    let body = text;

    const vnMatch = text.match(/(?:mã\s*đề|ma\s*de|đề\s*số|de\s*so|đề\s*thi|mđ|md|code)\s*(?:số|so)?\s*[:#\-|;\s]+([A-Za-z0-9_-]{2,12})/i);
    if (vnMatch) {
      detectedCode = normalizeExamCode(vnMatch[1]);
      body = text.replace(vnMatch[0], ' ');
    }

    if (!detectedCode && text.includes('|')) {
      const segs = text.split('|').map((s) => s.trim()).filter(Boolean);
      if (segs.length >= 2) {
        if (/^(QM|QM2025|TN|TNMAKER|SCAN|SCANTN|KEY|DA|MD|DE)$/i.test(segs[0]) && segs.length >= 3) {
          detectedCode = normalizeExamCode(segs[1]);
          let idx = 2;
          if (segs.length >= 4 && /^\d{1,3}$/.test(segs[2])) idx = 3;
          body = segs.slice(idx).join(' ');
        } else if (/^[A-Za-z0-9_-]{2,12}$/.test(segs[0]) && !/^[ABCD]{5,}$/i.test(segs[0])) {
          detectedCode = normalizeExamCode(segs[0]);
          let idx = 1;
          if (segs.length >= 3 && /^\d{1,3}$/.test(segs[1]) && segs[2].length >= 4) idx = 2;
          body = segs.slice(idx).join(' ');
        }
      }
    }

    if (!detectedCode) {
      const lead = text.match(/^([0-9]{3,6}|[A-Za-z]{1,3}[0-9]{2,5})\s*[:#;_\-\s\n\t]\s*([\s\S]+)$/);
      if (lead) { detectedCode = normalizeExamCode(lead[1]); body = lead[2]; }
    }
    if (!detectedCode) {
      const glued = text.match(/^([0-9]{3,4})([ABCD]{8,})$/i);
      if (glued) { detectedCode = glued[1]; body = glued[2]; }
    }

    let p1Text = body, p2 = [], p3 = [];
    const p2Split = body.split(/phần\s*(?:II|2)/i);
    if (p2Split.length >= 2) {
      p1Text = p2Split[0];
      const rest = p2Split.slice(1).join(' ');
      const p3Split = rest.split(/phần\s*(?:III|3)/i);
      const p2Matches = (p3Split[0] || '').toUpperCase().match(/[ĐDTS]{4}/g);
      if (p2Matches) p2 = p2Matches.map((m) => parseP2Quad(m)).filter(Boolean);
      if (p3Split.length >= 2) {
        const p3Matches = p3Split.slice(1).join(' ').match(/(?:câu\s*\d+\s*[:.\-]?\s*)?(-?\d+(?:[.,]\d+)?)/gi);
        if (p3Matches) p3 = p3Matches.map((m) => m.replace(/^câu\s*\d+\s*[:.\-]?\s*/i, '').trim()).filter(Boolean);
      }
    }

    let p1 = [];
    const numbered = extractNumberedP1(p1Text);
    if (numbered.size >= 4) p1 = mapToArray(numbered);
    if (p1.length < 4) {
      const toks = p1Text.split(/[\s,;|\/\-\n\t]+/).map((t) => singleAnswerLetter(t)).filter(Boolean);
      if (toks.length >= 4) p1 = toks;
    }
    if (p1.length < 4) {
      const runs = p1Text.toUpperCase().match(/[ABCD]{5,}/g);
      if (runs && runs.length) {
        const joined = runs.join('');
        if (joined.length >= 5) p1 = joined.split('');
      }
    }

    if (!p1.length && !p2.length && !p3.length) return null;
    return {
      code: detectedCode || fallbackCode || fileCode || '',
      codeDetected: Boolean(detectedCode),
      p1, p2, p3,
      format: detectedCode ? 'QR-Tự nhận mã đề' : 'QR-Chỉ chứa đáp án',
      rawText: text
    };
  }

  function parseTableMatrix(rows, contextCode = '') {
    if (!rows || rows.length < 2) return [];
    const results = [];
    const cleanRows = rows.map((r) => r.map((c) => String(c ?? '').trim())).filter((r) => r.some((c) => c !== ''));
    if (cleanRows.length < 2) return [];

    for (let hIdx = 0; hIdx < Math.min(4, cleanRows.length - 1); hIdx++) {
      const hdr = cleanRows[hIdx];
      let qCol = -1;
      const codeCols = [];
      hdr.forEach((cell, cIdx) => {
        if (/^(câu|cau|stt|tt|câu\s*hỏi|cau\s*hoi|câu\s*[\\\/]\s*mã)/i.test(cell)) {
          if (qCol === -1) qCol = cIdx;
        } else {
          const code = extractCodeFromHeading(cell);
          if (code && !/^(đáp|dap|án|an|điểm|diem|ghi|chu|chú)$/i.test(cell)) codeCols.push({ col: cIdx, code });
        }
      });

      if (qCol !== -1 && codeCols.length >= 1) {
        const qColCount = hdr.filter((c) => /^(câu|cau|stt|tt)$/i.test(c)).length;
        if (qColCount === 1) {
          const maps = codeCols.map((cc) => ({ code: cc.code, p1: new Map(), p2: [], p3: [] }));
          let section = 1;
          for (let r = hIdx + 1; r < cleanRows.length; r++) {
            const joined = cleanRows[r].join(' ');
            if (/phần\s*(II|2)/i.test(joined)) { section = 2; continue; }
            if (/phần\s*(III|3)/i.test(joined)) { section = 3; continue; }
            const qNum = parseQuestionNum(cleanRows[r][qCol]);
            if (!qNum) continue;
            maps.forEach((mObj, idx) => {
              const cellVal = cleanRows[r][codeCols[idx].col] || '';
              if (section === 1) {
                const ans = singleAnswerLetter(cellVal);
                if (ans) mObj.p1.set(qNum, ans);
                else { const q2 = parseP2Quad(cellVal); if (q2) mObj.p2.push(q2); }
              } else if (section === 2) {
                const q2 = parseP2Quad(cellVal); if (q2) mObj.p2.push(q2);
              } else if (section === 3 && cellVal.trim()) {
                mObj.p3.push(cellVal.trim());
              }
            });
          }
          const valid = maps.filter((m) => m.p1.size >= 4 || m.p2.length >= 1 || m.p3.length >= 1);
          if (valid.length) {
            valid.forEach((m) => results.push({
              code: m.code, codeDetected: true,
              p1: mapToArray(m.p1), p2: m.p2, p3: m.p3, sourceNote: 'Bảng nhiều cột mã đề'
            }));
            return results;
          }
        }
      }
    }

    for (let hIdx = 0; hIdx < Math.min(3, cleanRows.length - 1); hIdx++) {
      const hdr = cleanRows[hIdx];
      const qCols = [];
      hdr.forEach((cell, cIdx) => { const qn = parseQuestionNum(cell); if (qn >= 1) qCols.push({ col: cIdx, qNum: qn }); });
      if (qCols.length >= 5) {
        const codeCol = hdr.findIndex((c) => /(mã\s*đề|ma\s*de|đề|de|md|code)/i.test(c));
        const idCol = codeCol !== -1 ? codeCol : 0;
        for (let r = hIdx + 1; r < cleanRows.length; r++) {
          const row = cleanRows[r];
          const code = normalizeExamCode(row[idCol]);
          const map = new Map();
          qCols.forEach((qc) => { const a = singleAnswerLetter(row[qc.col]); if (a) map.set(qc.qNum, a); });
          if (map.size >= 4) results.push({ code: code || contextCode || '', codeDetected: Boolean(code), p1: mapToArray(map), p2: [], p3: [], sourceNote: 'Bảng ngang' });
        }
        if (results.length) return results;
      }
    }

    let pairMap = new Map(), inlineCode = contextCode;
    for (let r = 0; r < Math.min(2, cleanRows.length); r++) {
      const f = extractCodeFromHeading(cleanRows[r].join(' '));
      if (f) inlineCode = f;
    }
    for (let r = 0; r < cleanRows.length; r++) {
      const row = cleanRows[r];
      for (let c = 0; c < row.length - 1; c++) {
        const qn = parseQuestionNum(row[c]), ans = singleAnswerLetter(row[c + 1]);
        if (qn && ans) { pairMap.set(qn, ans); c++; }
      }
    }
    if (pairMap.size >= 4) {
      results.push({ code: inlineCode || '', codeDetected: Boolean(inlineCode), p1: mapToArray(pairMap), p2: [], p3: [], sourceNote: 'Bảng cặp Câu - Đáp án' });
      return results;
    }

    const stacked = new Map();
    for (let r = 0; r < cleanRows.length - 1; r++) {
      const top = cleanRows[r], bot = cleanRows[r + 1], pairs = [];
      for (let c = 0; c < Math.min(top.length, bot.length); c++) {
        const qn = parseQuestionNum(top[c]), a = singleAnswerLetter(bot[c]);
        if (qn && a) pairs.push([qn, a]);
      }
      if (pairs.length >= 3) { pairs.forEach(([q, a]) => stacked.set(q, a)); r++; }
    }
    if (stacked.size >= 4) {
      results.push({ code: inlineCode || '', codeDetected: Boolean(inlineCode), p1: mapToArray(stacked), p2: [], p3: [], sourceNote: 'Bảng 2 hàng' });
    }
    return results;
  }

  function parseTextSections(paragraphs, fileCode = '') {
    const results = [];
    let curCode = fileCode, buf = [];
    const flush = () => {
      if (!buf.length) return;
      const map = extractNumberedP1(buf.join(' '));
      if (map.size >= 4) results.push({ code: curCode || '', codeDetected: Boolean(curCode), p1: mapToArray(map), p2: [], p3: [], sourceNote: 'Văn bản đánh số' });
      buf = [];
    };
    paragraphs.forEach((p) => {
      const hc = extractCodeFromHeading(p);
      if (hc && p.length < 120) { flush(); curCode = hc; } else buf.push(p);
    });
    flush();
    return results;
  }

  function getXmlText(node) {
    const ts = node.getElementsByTagName('*');
    let out = '';
    for (let i = 0; i < ts.length; i++) {
      const ln = ts[i].localName;
      if (ln === 't') out += ts[i].textContent || '';
      else if (ln === 'tab') out += ' ';
      else if (ln === 'br') out += '\n';
    }
    return out.replace(/\s+/g, ' ').trim();
  }

  async function importWordAnswerKeys(buf, filename, fallbackCode = '') {
    const entries = await unzipEntries(buf);
    const docBytes = entries.get('word/document.xml');
    if (!docBytes) throw new Error('Không đọc được word/document.xml. Hãy lưu tệp Word dạng .docx.');
    const xmlDoc = new DOMParser().parseFromString(new TextDecoder('utf-8').decode(docBytes), 'application/xml');
    const body = xmlDoc.getElementsByTagNameNS('*', 'body')[0] || xmlDoc.documentElement;
    const fileCode = extractCodeFromFilename(filename);
    let curHeading = fileCode;
    const found = [], loose = [];

    for (let i = 0; i < body.childNodes.length; i++) {
      const node = body.childNodes[i];
      if (node.nodeType !== 1) continue;
      if (node.localName === 'p') {
        const t = getXmlText(node);
        if (!t) continue;
        const hc = extractCodeFromHeading(t);
        if (hc) curHeading = hc;
        loose.push(t);
      } else if (node.localName === 'tbl') {
        const trs = Array.from(node.childNodes).filter((n) => n.nodeType === 1 && n.localName === 'tr');
        const mat = trs.map((tr) => Array.from(tr.childNodes).filter((n) => n.nodeType === 1 && n.localName === 'tc').map(getXmlText));
        parseTableMatrix(mat, curHeading).forEach((k) => found.push(k));
      }
    }
    if (!found.length) parseTextSections(loose, fileCode).forEach((k) => found.push(k));
    return finalizeImportedKeys(found, filename, fallbackCode);
  }

  function colLettersToIndex(letters) {
    let idx = 0;
    for (let i = 0; i < letters.length; i++) idx = idx * 26 + (letters.charCodeAt(i) - 64);
    return idx - 1;
  }

  async function readXlsxOfflineSheets(buf) {
    const entries = await unzipEntries(buf);
    const dec = new TextDecoder('utf-8'), parser = new DOMParser();
    const shared = [];
    if (entries.get('xl/sharedStrings.xml')) {
      const d = parser.parseFromString(dec.decode(entries.get('xl/sharedStrings.xml')), 'application/xml');
      const sis = d.getElementsByTagNameNS('*', 'si');
      for (let i = 0; i < sis.length; i++) shared.push(sis[i].textContent || '');
    }
    const names = [];
    if (entries.get('xl/workbook.xml')) {
      const d = parser.parseFromString(dec.decode(entries.get('xl/workbook.xml')), 'application/xml');
      const shs = d.getElementsByTagNameNS('*', 'sheet');
      for (let i = 0; i < shs.length; i++) names.push(shs[i].getAttribute('name') || `Sheet${i + 1}`);
    }
    const paths = [...entries.keys()].filter((k) => /^xl\/worksheets\/sheet\d+\.xml$/i.test(k))
      .sort((a, b) => parseInt(a.match(/\d+/)[0], 10) - parseInt(b.match(/\d+/)[0], 10));

    return paths.map((sp, sIdx) => {
      const d = parser.parseFromString(dec.decode(entries.get(sp)), 'application/xml');
      const rNodes = d.getElementsByTagNameNS('*', 'row');
      const mat = [];
      for (let r = 0; r < rNodes.length; r++) {
        const cells = rNodes[r].getElementsByTagNameNS('*', 'c');
        const arr = [];
        for (let c = 0; c < cells.length; c++) {
          const cell = cells[c], ref = cell.getAttribute('r') || '';
          const cm = ref.match(/^([A-Z]+)/), ci = cm ? colLettersToIndex(cm[1]) : c;
          const t = cell.getAttribute('t');
          let v = '';
          if (t === 's') { const vn = cell.getElementsByTagNameNS('*', 'v')[0]; v = vn ? (shared[parseInt(vn.textContent, 10)] ?? '') : ''; }
          else if (t === 'inlineStr') v = cell.textContent || '';
          else { const vn = cell.getElementsByTagNameNS('*', 'v')[0]; v = vn ? (vn.textContent || '') : ''; }
          arr[ci] = v;
        }
        if (arr.length) mat.push(arr.map((x) => x ?? ''));
      }
      return { name: names[sIdx] || `Sheet${sIdx + 1}`, rows: mat };
    });
  }

  function parseCsvToRows(text) {
    return text.replace(/^\uFEFF/, '').split(/\r?\n/).filter((l) => l.trim() !== '').map((line) => {
      const sep = line.includes(';') && !line.includes(',') ? ';' : (line.includes('\t') ? '\t' : ',');
      return line.split(sep).map((c) => c.replace(/^"|"$/g, '').trim());
    });
  }

  async function importExcelAnswerKeys(buf, filename, fallbackCode = '') {
    const lower = String(filename || '').toLowerCase();
    let sheets = [];
    if (lower.endsWith('.csv') || lower.endsWith('.txt')) {
      sheets = [{ name: filename, rows: parseCsvToRows(new TextDecoder('utf-8').decode(new Uint8Array(buf))) }];
    } else if (typeof window.XLSX !== 'undefined') {
      const wb = window.XLSX.read(buf, { type: 'array' });
      sheets = wb.SheetNames.map((n) => ({ name: n, rows: window.XLSX.utils.sheet_to_json(wb.Sheets[n], { header: 1, defval: '' }) }));
    } else if (lower.endsWith('.xlsx')) {
      sheets = await readXlsxOfflineSheets(buf);
    } else {
      throw new Error('Để đọc tệp .xls cũ, hãy kết nối mạng hoặc lưu thành .xlsx.');
    }

    const fileCode = extractCodeFromFilename(filename);
    const found = [];
    sheets.forEach((sh) => {
      const shCode = extractCodeFromHeading(sh.name) || (/^\d{2,6}$/.test(sh.name.trim()) ? sh.name.trim() : '');
      const ctx = shCode || fileCode;
      const bounds = [];
      sh.rows.forEach((row, rIdx) => {
        const ne = row.map((c) => String(c ?? '').trim()).filter(Boolean);
        if (ne.length <= 2) {
          const hc = extractCodeFromHeading(ne.join(' '));
          if (hc) bounds.push({ row: rIdx, code: hc });
        }
      });
      if (bounds.length >= 2) {
        for (let b = 0; b < bounds.length; b++) {
          const sR = bounds[b].row, eR = b + 1 < bounds.length ? bounds[b + 1].row : sh.rows.length;
          parseTableMatrix(sh.rows.slice(sR, eR), bounds[b].code).forEach((k) => found.push(k));
        }
      } else {
        const parsed = parseTableMatrix(sh.rows, ctx);
        if (parsed.length) parsed.forEach((k) => found.push(k));
        else {
          const lines = sh.rows.map((r) => r.map((c) => String(c ?? '').trim()).filter(Boolean).join(' ')).filter(Boolean);
          parseTextSections(lines, ctx).forEach((k) => found.push(k));
        }
      }
    });
    return finalizeImportedKeys(found, filename, fallbackCode);
  }

  function finalizeImportedKeys(rawKeys, filename, fallbackCode) {
    const byCode = new Map();
    let autoN = 1;
    rawKeys.forEach((k) => {
      let code = normalizeExamCode(k.code);
      const codeDetected = Boolean(k.codeDetected && code);
      if (!code) {
        code = (fallbackCode && autoN === 1) ? fallbackCode : String(autoN).padStart(4, '0');
        autoN++;
      }
      const p1 = Array.isArray(k.p1) ? k.p1 : [];
      const p2 = Array.isArray(k.p2) ? k.p2 : [];
      const p3 = Array.isArray(k.p3) ? k.p3 : [];
      const validP1 = p1.filter((a) => VALID_OPTS.includes(a)).length;
      if (validP1 < 4 && !p2.length && !p3.length) return;

      const missingNums = [];
      p1.forEach((a, i) => { if (!VALID_OPTS.includes(a)) missingNums.push(i + 1); });

      const prev = byCode.get(code);
      if (!prev || validP1 > prev.validP1) {
        byCode.set(code, { code, codeDetected, p1, p2, p3, validP1, missingNums, sourceNote: k.sourceNote || filename });
      }
    });
    const keys = [...byCode.values()].sort((a, b) => String(a.code).localeCompare(String(b.code), 'vi', { numeric: true }));
    return { keys, filename };
  }

  async function importAnswerFile(file, fallbackCode = '') {
    const buf = await file.arrayBuffer();
    const lower = file.name.toLowerCase();
    if (lower.endsWith('.docx')) return importWordAnswerKeys(buf, file.name, fallbackCode);
    if (lower.endsWith('.xlsx') || lower.endsWith('.xls') || lower.endsWith('.csv') || lower.endsWith('.txt')) {
      return importExcelAnswerKeys(buf, file.name, fallbackCode);
    }
    throw new Error('Vui lòng chọn tệp Word (.docx) hoặc Excel (.xlsx, .xls, .csv).');
  }

  function parseStudentsText(rawText) {
    const list = [];
    const seen = new Set();
    String(rawText || '').replace(/^\uFEFF/, '').split(/\r?\n/).forEach((rawLine) => {
      const line = rawLine.trim();
      if (!line) return;
      // Bỏ dòng tiêu đề nếu dán nhầm từ Excel
      if (/^(stt|tt)[\s\t,;]+.*(sbd|mã|họ)/i.test(line)) return;
      if (/^(sbd|mã\s*sv|mã\s*hv)[\s\t,;]+(họ|tên)/i.test(line)) return;

      let id = '', name = '';
      if (/[\t,;|]/.test(line)) {
        const parts = line.split(/[\t,;|]+/).map((x) => x.trim()).filter(Boolean);
        if (parts.length >= 3 && /^\d{1,3}\.?$/.test(parts[0])) {
          id = parts[1];
          name = parts.slice(2).join(' ');
        } else if (parts.length >= 2) {
          id = parts[0];
          name = parts.slice(1).join(' ');
        }
      } else {
        // Hỗ trợ gõ hoặc dán cách bằng khoảng trắng / dấu gạch: "1. 00025001 Nguyễn Văn An" hoặc "00025001 - Nguyễn Văn An"
        const cleaned = line.replace(/^\d{1,3}[\.)]\s+/, '');
        const mDash = cleaned.match(/^([A-Za-z0-9_\.\-]{2,20})\s*[-–—:]\s*(.+)$/);
        if (mDash) {
          id = mDash[1].trim();
          name = mDash[2].trim();
        } else {
          const mSpace = cleaned.match(/^([A-Za-z0-9_\.]{2,20})\s+(.+)$/);
          if (mSpace) {
            id = mSpace[1].trim();
            name = mSpace[2].trim();
          }
        }
      }
      id = String(id || '').trim();
      name = String(name || '').replace(/\s+/g, ' ').trim();
      if (!id && !name) return;
      const key = id.toLowerCase();
      if (key && seen.has(key)) return;
      if (key) seen.add(key);
      list.push({ id: id || String(list.length + 1), name: name || '(Chưa có tên)' });
    });
    return list;
  }

  async function importStudentsFile(file) {
    const buf = await file.arrayBuffer();
    const lower = String(file.name || '').toLowerCase();
    let rows = [];
    if (lower.endsWith('.csv') || lower.endsWith('.txt')) {
      const txt = new TextDecoder('utf-8').decode(new Uint8Array(buf));
      const direct = parseStudentsText(txt);
      if (direct.length) return direct;
      rows = parseCsvToRows(txt);
    } else if (typeof window.XLSX !== 'undefined') {
      const wb = window.XLSX.read(buf, { type: 'array' });
      rows = window.XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { header: 1, defval: '' });
    } else if (lower.endsWith('.xlsx')) {
      const shs = await readXlsxOfflineSheets(buf);
      rows = shs.length ? shs[0].rows : [];
    } else {
      throw new Error('Vui lòng chọn tệp Excel (.xlsx, .xls), .csv hoặc .txt');
    }

    // Tự động tìm dòng tiêu đề trong 15 dòng đầu (hỗ trợ cả danh sách trường học có tiêu ngữ phía trên & tách cột Họ đệm + Tên)
    let hdrRow = -1, idCol = -1, fullNameCol = -1, lastNameCol = -1, firstNameCol = -1;
    for (let r = 0; r < Math.min(15, rows.length); r++) {
      const row = rows[r] || [];
      let tmpId = -1, tmpFull = -1, tmpLast = -1, tmpFirst = -1;
      row.forEach((cell, cIdx) => {
        const s = String(cell ?? '').trim().toLowerCase();
        if (!s) return;
        if (/^(sbd|số\s*báo\s*danh|mã\s*sv|mã\s*hv|mã\s*hs|mã\s*sinh\s*viên|mã\s*học\s*viên|mã\s*học\s*sinh|msv|id)/i.test(s) || /sbd|mã\s*(sv|hv|hs)/i.test(s)) {
          if (tmpId === -1) tmpId = cIdx;
        } else if (/họ\s*(và|&)\s*tên|họ\s*tên|fullname/i.test(s)) {
          if (tmpFull === -1) tmpFull = cIdx;
        } else if (/^(họ\s*đệm|họ\s*lót|họ\s*và\s*tên\s*đệm|họ)$/i.test(s)) {
          if (tmpLast === -1) tmpLast = cIdx;
        } else if (/^(tên|tên\s*hs|tên\s*sv|tên\s*hv)$/i.test(s)) {
          if (tmpFirst === -1) tmpFirst = cIdx;
        }
      });
      if (tmpId !== -1 && (tmpFull !== -1 || tmpLast !== -1 || tmpFirst !== -1)) {
        hdrRow = r; idCol = tmpId; fullNameCol = tmpFull; lastNameCol = tmpLast; firstNameCol = tmpFirst;
        break;
      }
      if (tmpFull !== -1 || (tmpLast !== -1 && tmpFirst !== -1)) {
        hdrRow = r; fullNameCol = tmpFull; lastNameCol = tmpLast; firstNameCol = tmpFirst;
        break;
      }
    }

    const list = [];
    const seen = new Set();
    const startRow = hdrRow >= 0 ? hdrRow + 1 : 0;

    for (let r = startRow; r < rows.length; r++) {
      const row = rows[r];
      if (!row || !row.length) continue;
      let id = '', name = '';

      if (hdrRow >= 0) {
        if (idCol >= 0) id = String(row[idCol] ?? '').trim();
        if (fullNameCol >= 0) {
          name = String(row[fullNameCol] ?? '').trim();
          // Nếu có thêm cột Tên kế bên cột Họ đệm
          if (firstNameCol >= 0 && firstNameCol !== fullNameCol) {
            const fn = String(row[firstNameCol] ?? '').trim();
            if (fn && !name.endsWith(fn)) name = (name + ' ' + fn).trim();
          }
        } else {
          const ln = lastNameCol >= 0 ? String(row[lastNameCol] ?? '').trim() : '';
          const fn = firstNameCol >= 0 ? String(row[firstNameCol] ?? '').trim() : '';
          name = (ln + ' ' + fn).trim();
        }
        // Bỏ dòng tổng kết / chữ ký cuối bảng
        if (!name || /^(tổng|cộng|người\s*lập|giáo\s*viên|hiệu\s*trưởng|ngày\s*\d)/i.test(name)) continue;
        if (!id) id = String(list.length + 1).padStart(4, '0');
      } else {
        const vals = row.map((c) => String(c ?? '').trim());
        const c0 = vals[0] || '', c1 = vals[1] || '', c2 = vals[2] || '', c3 = vals[3] || '';
        if (r === 0 && /stt|mã|sbd|họ/i.test(c0 + c1)) continue;
        if (/^\d{1,3}$/.test(c0) && c1 && c2) {
          id = c1;
          name = (c3 && !/^\d/.test(c3) && c3.length <= 18 && c2.split(/\s+/).length <= 3) ? `${c2} ${c3}` : c2;
        } else if (c0 && c1) {
          id = c0;
          name = c1;
        }
      }

      id = id.replace(/\.0$/, '').trim();
      name = name.replace(/\s+/g, ' ').trim();
      if (!id || !name) continue;
      if (/^(tổng|cộng|ghi\s*chú)/i.test(id + ' ' + name)) continue;
      const key = id.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      list.push({ id, name });
    }
    return list;
  }

  window.HKNImporters = { parseQrAnswerPayload, importAnswerFile, importStudentsFile, parseStudentsText, extractCodeFromFilename };
})();
