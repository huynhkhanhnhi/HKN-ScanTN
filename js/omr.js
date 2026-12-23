(function () {
  const P3_SYMBOLS = ['-', ',', '0', '1', '2', '3', '4', '5', '6', '7', '8', '9'];

  function computeHomography(dstPts) {
    const src = [[0, 0], [1, 0], [1, 1], [0, 1]];
    const A = [], B = [];
    for (let i = 0; i < 4; i++) {
      const [u, v] = src[i];
      const { x, y } = dstPts[i];
      A.push([u, v, 1, 0, 0, 0, -u * x, -v * x]);
      B.push(x);
      A.push([0, 0, 0, u, v, 1, -u * y, -v * y]);
      B.push(y);
    }
    const n = 8;
    for (let i = 0; i < n; i++) {
      let maxRow = i;
      for (let k = i + 1; k < n; k++) if (Math.abs(A[k][i]) > Math.abs(A[maxRow][i])) maxRow = k;
      [A[i], A[maxRow]] = [A[maxRow], A[i]];
      [B[i], B[maxRow]] = [B[maxRow], B[i]];
      const pivot = A[i][i] || 1e-12;
      for (let k = i + 1; k < n; k++) {
        const f = A[k][i] / pivot;
        for (let j = i; j < n; j++) A[k][j] -= f * A[i][j];
        B[k] -= f * B[i];
      }
    }
    const h = new Array(n).fill(0);
    for (let i = n - 1; i >= 0; i--) {
      let s = B[i];
      for (let j = i + 1; j < n; j++) s -= A[i][j] * h[j];
      h[i] = s / (A[i][i] || 1e-12);
    }
    return [...h, 1];
  }

  function projectPoint(H, u, v) {
    const d = H[6] * u + H[7] * v + H[8];
    return {
      x: (H[0] * u + H[1] * v + H[2]) / (d || 1),
      y: (H[3] * u + H[4] * v + H[5]) / (d || 1)
    };
  }

  function detectCornerMarkers(imageData, W, H, template) {
    const data = imageData.data;
    const scale = Math.min(1, 720 / Math.max(W, H));
    const sw = Math.max(120, Math.round(W * scale));
    const sh = Math.max(120, Math.round(H * scale));

    const gray = new Float32Array(sw * sh);
    for (let y = 0; y < sh; y++) {
      const sy = Math.min(H - 1, Math.floor(y / scale));
      const rOff = sy * W, dOff = y * sw;
      for (let x = 0; x < sw; x++) {
        const sx = Math.min(W - 1, Math.floor(x / scale));
        const idx = (rOff + sx) * 4;
        gray[dOff + x] = 0.299 * data[idx] + 0.587 * data[idx + 1] + 0.114 * data[idx + 2];
      }
    }

    const iw = sw + 1;
    const ii = new Float64Array(iw * (sh + 1));
    for (let y = 0; y < sh; y++) {
      let rs = 0;
      const gOff = y * sw, cR = (y + 1) * iw, pR = y * iw;
      for (let x = 0; x < sw; x++) { rs += gray[gOff + x]; ii[cR + x + 1] = ii[pR + x + 1] + rs; }
    }

    const rad = Math.max(12, Math.round(sw * 0.04));
    const bin = new Uint8Array(sw * sh);
    for (let y = 0; y < sh; y++) {
      const y0 = Math.max(0, y - rad), y1 = Math.min(sh - 1, y + rad);
      const r0 = y0 * iw, r1 = (y1 + 1) * iw, rowOff = y * sw;
      for (let x = 0; x < sw; x++) {
        const x0 = Math.max(0, x - rad), x1 = Math.min(sw - 1, x + rad);
        const area = (x1 - x0 + 1) * (y1 - y0 + 1);
        const mean = (ii[r1 + x1 + 1] - ii[r0 + x1 + 1] - ii[r1 + x0] + ii[r0 + x0]) / area;
        bin[rowOff + x] = (gray[rowOff + x] < mean - 32 && gray[rowOff + x] < 135) ? 1 : 0;
      }
    }

    const visited = new Uint8Array(sw * sh);
    const candidates = [];
    const minSide = Math.max(5, Math.round(sw * 0.011));
    const maxSide = Math.max(24, Math.round(sw * 0.048));
    const queue = new Int32Array(sw * sh);

    for (let y = 1; y < sh - 1; y++) {
      for (let x = 1; x < sw - 1; x++) {
        const p = y * sw + x;
        if (!bin[p] || visited[p]) continue;
        let qh = 0, qt = 0;
        queue[qt++] = p; visited[p] = 1;
        let minX = x, maxX = x, minY = y, maxY = y, area = 0;
        while (qh < qt) {
          const cur = queue[qh++];
          const cy = Math.floor(cur / sw), cx = cur - cy * sw;
          area++;
          if (cx < minX) minX = cx; if (cx > maxX) maxX = cx;
          if (cy < minY) minY = cy; if (cy > maxY) maxY = cy;
          if (area > maxSide * maxSide * 2) break;
          for (const nb of [cur - 1, cur + 1, cur - sw, cur + sw]) {
            if (nb >= 0 && nb < sw * sh && bin[nb] && !visited[nb]) { visited[nb] = 1; queue[qt++] = nb; }
          }
        }
        const bw = maxX - minX + 1, bh = maxY - minY + 1;
        if (bw >= minSide && bw <= maxSide && bh >= minSide && bh <= maxSide) {
          const aspect = bw / bh, fill = area / (bw * bh);
          if (aspect >= 0.70 && aspect <= 1.42 && fill >= 0.72) {
            const cx = (minX + maxX) / 2, cy = (minY + maxY) / 2;
            const pad = Math.max(4, Math.round(bw * 0.45));
            let whiteVotes = 0, ringChecks = 0;
            for (const [rx, ry] of [[cx, minY - pad], [cx, maxY + pad], [minX - pad, cy], [maxX + pad, cy]]) {
              const ix = Math.round(rx), iy = Math.round(ry);
              if (ix >= 0 && ix < sw && iy >= 0 && iy < sh) {
                ringChecks++;
                if (gray[iy * sw + ix] > 140) whiteVotes++;
              }
            }
            if (ringChecks >= 2 && whiteVotes >= 2) {
              candidates.push({ x: cx / scale, y: cy / scale, area: area / (scale * scale), relX: cx / sw, relY: cy / sh });
            }
          }
        }
      }
    }

    const defRel = (template && template.defaultRelCorners) || [
      { x: 0.05, y: 0.05 }, { x: 0.95, y: 0.05 }, { x: 0.95, y: 0.95 }, { x: 0.05, y: 0.95 }
    ];
    const defPts = defRel.map((p) => ({ x: p.x * W, y: p.y * H }));

    function pickCorner(quadFilter, cornerTarget) {
      const pool = candidates.filter(quadFilter);
      if (!pool.length) return null;
      pool.sort((a, b) => Math.hypot(a.relX - cornerTarget[0], a.relY - cornerTarget[1]) - Math.hypot(b.relX - cornerTarget[0], b.relY - cornerTarget[1]));
      return { x: pool[0].x, y: pool[0].y };
    }

    const tl = pickCorner((c) => c.relX < 0.30 && c.relY < 0.28, [0, 0]);
    const tr = pickCorner((c) => c.relX > 0.70 && c.relY < 0.28, [1, 0]);
    const br = pickCorner((c) => c.relX > 0.70 && c.relY > 0.72, [1, 1]);
    const bl = pickCorner((c) => c.relX < 0.30 && c.relY > 0.72, [0, 1]);
    const hits = [tl, tr, br, bl].filter(Boolean).length;

    if (hits === 4) return { corners: [tl, tr, br, bl], method: '4-corners', hits: 4 };
    if (hits === 3) {
      return {
        corners: [
          tl || { x: bl.x + (tr.x - br.x), y: bl.y + (tr.y - br.y) },
          tr || { x: tl.x + (br.x - bl.x), y: tl.y + (br.y - bl.y) },
          br || { x: tr.x + (bl.x - tl.x), y: tr.y + (bl.y - tl.y) },
          bl || { x: tl.x + (br.x - tr.x), y: tl.y + (br.y - tr.y) }
        ],
        method: '3-corners-flex', hits: 3
      };
    }

    let pMinX = W, pMaxX = 0, pMinY = H, pMaxY = 0, brightCnt = 0;
    for (let y = 4; y < sh - 4; y += 2) {
      for (let x = 4; x < sw - 4; x += 2) {
        if (gray[y * sw + x] > 165) {
          brightCnt++;
          const rx = x / scale, ry = y / scale;
          if (rx < pMinX) pMinX = rx; if (rx > pMaxX) pMaxX = rx;
          if (ry < pMinY) pMinY = ry; if (ry > pMaxY) pMaxY = ry;
        }
      }
    }
    if (brightCnt > 200 && (pMaxX - pMinX) > W * 0.4 && (pMaxY - pMinY) > H * 0.4) {
      const pw = pMaxX - pMinX, ph = pMaxY - pMinY;
      return { corners: defRel.map((r) => ({ x: pMinX + r.x * pw, y: pMinY + r.y * ph })), method: 'paper-flex', hits };
    }
    return { corners: defPts, method: 'manual-adjust', hits };
  }

  function analyzeSheet(imageData, W, H, corners, template, structure, codeDigits = 4, sensitivity = 0.19) {
    const data = imageData.data;
    const Hmat = computeHomography(corners);
    const spanX = Math.hypot(corners[1].x - corners[0].x, corners[1].y - corners[0].y);

    function sampleBubbleFill(cx, cy, rIn, rBgIn, rBgOut) {
      const x0 = Math.max(0, Math.floor(cx - rBgOut)), x1 = Math.min(W - 1, Math.ceil(cx + rBgOut));
      const y0 = Math.max(0, Math.floor(cy - rBgOut)), y1 = Math.min(H - 1, Math.ceil(cy + rBgOut));
      const rIn2 = rIn * rIn, rBgIn2 = rBgIn * rBgIn, rBgOut2 = rBgOut * rBgOut;
      let inSum = 0, inCnt = 0;
      const bgVals = [];
      for (let y = y0; y <= y1; y++) {
        const dy = y - cy, rowOff = y * W;
        for (let x = x0; x <= x1; x++) {
          const dx = x - cx, d2 = dx * dx + dy * dy;
          if (d2 <= rIn2) {
            const idx = (rowOff + x) * 4;
            inSum += 0.299 * data[idx] + 0.587 * data[idx + 1] + 0.114 * data[idx + 2];
            inCnt++;
          } else if (d2 >= rBgIn2 && d2 <= rBgOut2) {
            const idx = (rowOff + x) * 4;
            bgVals.push(0.299 * data[idx] + 0.587 * data[idx + 1] + 0.114 * data[idx + 2]);
          }
        }
      }
      const vIn = inCnt > 0 ? inSum / inCnt : 255;
      let vBg = 255;
      if (bgVals.length > 0) {
        bgVals.sort((a, b) => a - b);
        vBg = bgVals[Math.min(bgVals.length - 1, Math.floor(bgVals.length * 0.78))];
      }
      return Math.max(0, (vBg - vIn) / Math.max(40, vBg));
    }

    // Quy tắc chấm ưu tiên ô đậm nhất:
    // - Không tô -> '' (không chấm)
    // - Có 2 ô tô đậm/lợt -> chọn ô đậm nhất (sorted[0]) và gắn cờ 'darkest_pref'
    function pickDarkestBubble(group, minFill = sensitivity) {
      if (!group.length) return { value: '', status: 'blank', darkest: 0 };
      const rawVals = group.map((g) => g.fill).sort((a, b) => a - b);
      const baseIdx = group.length <= 2 ? 0 : Math.min(1, rawVals.length - 1);
      const baseline = Math.min(rawVals[baseIdx], 0.12);
      const scored = group.map((g) => ({ label: g.label, sc: Math.max(0, g.fill - baseline), pt: g.pt })).sort((a, b) => b.sc - a.sc);
      const best = scored[0], second = scored[1] || { sc: 0 };

      if (best.sc < minFill) return { value: '', status: 'blank', darkest: best.sc };
      if (second.sc >= minFill) return { value: best.label, status: 'darkest_pref', altLabel: second.label, darkest: best.sc };
      return { value: best.label, status: best.sc < (minFill + 0.07) ? 'low_conf' : 'ok', darkest: best.sc };
    }

    const sr = Math.max(3, (template.sbdR || 0.006) * spanX * 0.72);
    const sbdMarks = [];
    let sbdRaw = '', sbdFilled = 0;
    (template.sbdCols || []).forEach((u) => {
      const grp = (template.headerRows || []).map((v, d) => {
        const pt = projectPoint(Hmat, u, v);
        return { label: String(d), fill: sampleBubbleFill(pt.x, pt.y, sr, sr * 1.4, sr * 2.1), pt };
      });
      const r = pickDarkestBubble(grp, sensitivity);
      if (r.value !== '') {
        sbdRaw += r.value; sbdFilled++;
        const hit = grp.find((g) => g.label === r.value);
        if (hit) sbdMarks.push({ x: hit.pt.x, y: hit.pt.y, r: sr * 1.5 });
      }
    });

    const allCodeCols = template.codeCols4 || [];
    const activeCodeCols = codeDigits === 3 ? allCodeCols.slice(-3) : allCodeCols;
    const codeMarks = [];
    let codeRaw = '', codeFilled = 0;
    activeCodeCols.forEach((u) => {
      const grp = (template.headerRows || []).map((v, d) => {
        const pt = projectPoint(Hmat, u, v);
        return { label: String(d), fill: sampleBubbleFill(pt.x, pt.y, sr, sr * 1.4, sr * 2.1), pt };
      });
      const r = pickDarkestBubble(grp, sensitivity);
      if (r.value !== '') {
        codeRaw += r.value; codeFilled++;
        const hit = grp.find((g) => g.label === r.value);
        if (hit) codeMarks.push({ x: hit.pt.x, y: hit.pt.y, r: sr * 1.5 });
      }
    });

    const br = Math.max(4, (template.bubbleR || 0.0072) * spanX * 0.72);
    const p1Coords = window.HKNTemplates.getPart1QuestionCoords(template, structure.p1Count || 0);
    const p1Ans = [], p1Status = [], p1Positions = [];
    p1Coords.forEach((q) => {
      const grp = [], bPts = [];
      q.bubbles.forEach((b) => {
        const pt = projectPoint(Hmat, b.x, b.y);
        grp.push({ label: b.opt, fill: sampleBubbleFill(pt.x, pt.y, br, br * 1.45, br * 2.15), pt });
        bPts.push({ opt: b.opt, x: pt.x, y: pt.y, r: br * 1.55 });
      });
      const r = pickDarkestBubble(grp, sensitivity);
      p1Ans.push(r.value); p1Status.push(r.status);
      p1Positions.push({ num: q.num, bubbles: bPts });
    });

    const p2Count = Math.min(structure.p2Count || 0, (template.p2Questions || []).length);
    const p2Ans = [], p2Status = [], p2Positions = [];
    for (let qIdx = 0; qIdx < p2Count; qIdx++) {
      const qDef = template.p2Questions[qIdx];
      const qVals = [], qSts = [], qSubPts = [];
      for (let sub = 0; sub < 4; sub++) {
        const y = qDef.rows[sub];
        const ptD = projectPoint(Hmat, qDef.cols[0], y), ptS = projectPoint(Hmat, qDef.cols[1], y);
        const grp = [
          { label: 'Đ', fill: sampleBubbleFill(ptD.x, ptD.y, br, br * 1.45, br * 2.15), pt: ptD },
          { label: 'S', fill: sampleBubbleFill(ptS.x, ptS.y, br, br * 1.45, br * 2.15), pt: ptS }
        ];
        const r = pickDarkestBubble(grp, sensitivity);
        qVals.push(r.value); qSts.push(r.status);
        qSubPts.push({ sub, bubbles: [{ opt: 'Đ', x: ptD.x, y: ptD.y, r: br * 1.5 }, { opt: 'S', x: ptS.x, y: ptS.y, r: br * 1.5 }] });
      }
      p2Ans.push(qVals); p2Status.push(qSts); p2Positions.push({ num: qIdx + 1, subs: qSubPts });
    }

    const p3Count = Math.min(structure.p3Count || 0, (template.p3Questions || []).length);
    const p3Ans = [], p3Positions = [];
    const r3 = Math.max(3.5, br * 0.9);
    for (let qIdx = 0; qIdx < p3Count; qIdx++) {
      const qDef = template.p3Questions[qIdx];
      let valStr = '';
      const colMarks = [];
      for (let c = 0; c < 4; c++) {
        const u = qDef.cols[c], grp = [];
        for (let r = 0; r < 12; r++) {
          if (r === 0 && c !== 0) continue;
          if (r === 1 && (c === 0 || c === 3)) continue;
          const pt = projectPoint(Hmat, u, qDef.rows[r]);
          grp.push({ label: P3_SYMBOLS[r], fill: sampleBubbleFill(pt.x, pt.y, r3, r3 * 1.4, r3 * 2.05), pt });
        }
        const res = pickDarkestBubble(grp, sensitivity);
        if (res.value !== '') {
          valStr += res.value;
          const hit = grp.find((g) => g.label === res.value);
          if (hit) colMarks.push({ col: c, val: res.value, x: hit.pt.x, y: hit.pt.y, r: r3 * 1.5 });
        }
      }
      p3Ans.push(valStr);
      p3Positions.push({ num: qIdx + 1, marks: colMarks, qDef });
    }

    return {
      detectedSbd: sbdFilled >= 3 ? sbdRaw : '',
      sbdComplete: sbdFilled === (template.sbdCols || []).length,
      detectedExamCode: codeFilled === activeCodeCols.length ? codeRaw : (codeFilled >= 2 ? codeRaw : ''),
      codeComplete: codeFilled === activeCodeCols.length,
      sbdMarks, codeMarks,
      p1: p1Ans, p1Status, p1Positions,
      p2: p2Ans, p2Status, p2Positions,
      p3: p3Ans, p3Positions, Hmat
    };
  }

  function drawOverlay(ctx, sourceCanvas, corners, analysis, studentAns, examKey, gradeObj, showHandles = true) {
    const W = ctx.canvas.width, H = ctx.canvas.height;
    ctx.clearRect(0, 0, W, H);
    ctx.drawImage(sourceCanvas, 0, 0);
    ctx.save();

    if (showHandles && corners) {
      ctx.strokeStyle = 'rgba(26, 115, 232, 0.85)';
      ctx.lineWidth = Math.max(2, W * 0.0022);
      ctx.setLineDash([10, 6]);
      ctx.beginPath();
      ctx.moveTo(corners[0].x, corners[0].y);
      for (let i = 1; i < 4; i++) ctx.lineTo(corners[i].x, corners[i].y);
      ctx.closePath();
      ctx.stroke();
      ctx.setLineDash([]);
    }

    if (analysis) {
      (analysis.sbdMarks || []).forEach((m) => {
        ctx.beginPath(); ctx.arc(m.x, m.y, m.r, 0, Math.PI * 2);
        ctx.strokeStyle = '#1a73e8'; ctx.lineWidth = 2.4; ctx.stroke();
      });
      (analysis.codeMarks || []).forEach((m) => {
        ctx.beginPath(); ctx.arc(m.x, m.y, m.r, 0, Math.PI * 2);
        ctx.strokeStyle = '#1db964'; ctx.lineWidth = 2.4; ctx.stroke();
      });

      if (examKey) {
        (analysis.p1Positions || []).forEach((pos, idx) => {
          const chosen = (studentAns.p1 && studentAns.p1[idx]) || '';
          const correct = (examKey.p1 && examKey.p1[idx]) || '';
          const st = (analysis.p1Status && analysis.p1Status[idx]) || 'ok';
          const isRight = chosen && chosen === correct;
          pos.bubbles.forEach((b) => {
            if (b.opt === chosen && isRight) {
              ctx.beginPath(); ctx.arc(b.x, b.y, b.r, 0, Math.PI * 2);
              ctx.fillStyle = 'rgba(29, 185, 100, 0.40)'; ctx.fill();
              ctx.lineWidth = 2.8; ctx.strokeStyle = st === 'darkest_pref' ? '#7c3aed' : '#1db964'; ctx.stroke();
            } else if (b.opt === chosen && !isRight) {
              ctx.beginPath(); ctx.arc(b.x, b.y, b.r, 0, Math.PI * 2);
              ctx.fillStyle = 'rgba(220, 38, 38, 0.38)'; ctx.fill();
              ctx.lineWidth = 2.8; ctx.strokeStyle = '#dc2626'; ctx.stroke();
            } else if (b.opt === correct && !isRight) {
              ctx.beginPath(); ctx.arc(b.x, b.y, b.r, 0, Math.PI * 2);
              ctx.lineWidth = 3; ctx.strokeStyle = '#f59e0b'; ctx.stroke();
            }
          });
        });

        (analysis.p2Positions || []).forEach((qPos, qIdx) => {
          const stuQ = (studentAns.p2 && studentAns.p2[qIdx]) || [];
          const keyQ = (examKey.p2 && examKey.p2[qIdx]) || [];
          qPos.subs.forEach((subObj, sIdx) => {
            const chosen = stuQ[sIdx] || '', correct = keyQ[sIdx] || '';
            const isRight = chosen && chosen === correct;
            subObj.bubbles.forEach((b) => {
              if (b.opt === chosen && isRight) {
                ctx.beginPath(); ctx.arc(b.x, b.y, b.r, 0, Math.PI * 2);
                ctx.fillStyle = 'rgba(29, 185, 100, 0.40)'; ctx.fill();
                ctx.lineWidth = 2.5; ctx.strokeStyle = '#1db964'; ctx.stroke();
              } else if (b.opt === chosen && !isRight) {
                ctx.beginPath(); ctx.arc(b.x, b.y, b.r, 0, Math.PI * 2);
                ctx.fillStyle = 'rgba(220, 38, 38, 0.38)'; ctx.fill();
                ctx.lineWidth = 2.5; ctx.strokeStyle = '#dc2626'; ctx.stroke();
              } else if (b.opt === correct && !isRight) {
                ctx.beginPath(); ctx.arc(b.x, b.y, b.r, 0, Math.PI * 2);
                ctx.lineWidth = 2.6; ctx.strokeStyle = '#f59e0b'; ctx.stroke();
              }
            });
          });
        });

        (analysis.p3Positions || []).forEach((qPos, qIdx) => {
          const stuVal = String((studentAns.p3 && studentAns.p3[qIdx]) || '').replace(/\./g, ',');
          const keyVal = String((examKey.p3 && examKey.p3[qIdx]) || '').replace(/\./g, ',');
          const ok = stuVal && keyVal && stuVal === keyVal;
          qPos.marks.forEach((m) => {
            ctx.beginPath(); ctx.arc(m.x, m.y, m.r, 0, Math.PI * 2);
            ctx.fillStyle = ok ? 'rgba(29, 185, 100, 0.38)' : 'rgba(220, 38, 38, 0.38)'; ctx.fill();
            ctx.lineWidth = 2.5; ctx.strokeStyle = ok ? '#1db964' : '#dc2626'; ctx.stroke();
          });
        });
      }
    }

    if (gradeObj) {
      const bw = Math.round(W * 0.25), bh = Math.round(bw * 0.46);
      const bx = Math.round(W * 0.04), by = Math.round(H * 0.04);
      ctx.fillStyle = 'rgba(21, 88, 176, 0.93)';
      ctx.fillRect(bx, by, bw, bh);
      ctx.strokeStyle = '#ffffff'; ctx.lineWidth = 2.5; ctx.strokeRect(bx, by, bw, bh);
      ctx.fillStyle = '#ffffff'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.font = `bold ${Math.round(bh * 0.45)}px "Segoe UI", Arial, sans-serif`;
      ctx.fillText(`${gradeObj.totalScore.toFixed(2)} đ`, bx + bw / 2, by + bh * 0.40);
      ctx.font = `600 ${Math.round(bh * 0.20)}px "Segoe UI", Arial, sans-serif`;
      ctx.fillText(`Đề ${examKey ? examKey.code : '--'} · P1:${gradeObj.p1Score} P2:${gradeObj.p2Score} P3:${gradeObj.p3Score}`, bx + bw / 2, by + bh * 0.78);
    }

    if (showHandles && corners) {
      const handleR = Math.max(12, W * 0.016);
      corners.forEach((pt, idx) => {
        ctx.beginPath(); ctx.arc(pt.x, pt.y, handleR, 0, Math.PI * 2);
        ctx.fillStyle = 'rgba(26, 115, 232, 0.92)'; ctx.fill();
        ctx.lineWidth = 3; ctx.strokeStyle = '#ffffff'; ctx.stroke();
        ctx.fillStyle = '#ffffff';
        ctx.font = `bold ${Math.round(handleR * 1.05)}px sans-serif`;
        ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
        ctx.fillText(String(idx + 1), pt.x, pt.y + 1);
      });
    }
    ctx.restore();
  }

  function renderDemoFilledOnTemplate(bgImg, template, exam, examKey, student) {
    const c = document.createElement('canvas');
    c.width = bgImg.naturalWidth || bgImg.width || 893;
    c.height = bgImg.naturalHeight || bgImg.height || 1264;
    const ctx = c.getContext('2d');
    ctx.drawImage(bgImg, 0, 0, c.width, c.height);

    const corners = template.defaultRelCorners.map((p) => ({ x: p.x * c.width, y: p.y * c.height }));
    const Hmat = computeHomography(corners);
    const spanX = corners[1].x - corners[0].x;
    const sr = Math.max(4, (template.sbdR || 0.0058) * spanX * 0.95);
    const br = Math.max(5, (template.bubbleR || 0.0072) * spanX * 0.95);
    const fillCircle = (u, v, r, shade = '#1a1a22') => {
      const pt = projectPoint(Hmat, u, v);
      ctx.beginPath(); ctx.arc(pt.x, pt.y, r, 0, Math.PI * 2); ctx.fillStyle = shade; ctx.fill();
    };

    const sbdStr = String(student ? student.id : '00025001').replace(/\D/g, '').padStart(template.sbdCols.length, '0').slice(-template.sbdCols.length);
    template.sbdCols.forEach((u, i) => {
      const d = parseInt(sbdStr[i], 10);
      if (!isNaN(d) && template.headerRows[d] !== undefined) fillCircle(u, template.headerRows[d], sr);
    });

    const codeCols = exam.codeDigits === 3 ? template.codeCols4.slice(-3) : template.codeCols4;
    const codeStr = String(examKey.code).replace(/\D/g, '').padStart(codeCols.length, '0').slice(-codeCols.length);
    codeCols.forEach((u, i) => {
      const d = parseInt(codeStr[i], 10);
      if (!isNaN(d) && template.headerRows[d] !== undefined) fillCircle(u, template.headerRows[d], sr);
    });

    const p1Coords = window.HKNTemplates.getPart1QuestionCoords(template, exam.structure.p1Count);
    const opts = ['A', 'B', 'C', 'D'];
    p1Coords.forEach((q, idx) => {
      const correct = (examKey.p1 && examKey.p1[idx]) || 'A';
      if (idx === 4) return; // Câu 5 bỏ trống -> không chấm
      if (idx === 2) {
        // Câu 3: 1 ô tô lợt + 1 ô tô đậm -> kiểm chứng quy tắc ưu tiên ô đậm nhất!
        const lightOpt = opts.find((o) => o !== correct) || 'B';
        const bLight = q.bubbles.find((b) => b.opt === lightOpt);
        const bDark = q.bubbles.find((b) => b.opt === correct);
        if (bLight) fillCircle(bLight.x, bLight.y, br, 'rgba(130, 130, 140, 0.55)');
        if (bDark) fillCircle(bDark.x, bDark.y, br, '#111115');
        return;
      }
      const chosen = (idx === 7) ? (opts.find((o) => o !== correct) || 'B') : correct;
      const b = q.bubbles.find((x) => x.opt === chosen);
      if (b) fillCircle(b.x, b.y, br, '#1a1a22');
    });

    const p2Count = Math.min(exam.structure.p2Count || 0, (template.p2Questions || []).length);
    for (let q = 0; q < p2Count; q++) {
      const qDef = template.p2Questions[q];
      const keyQ = (examKey.p2 && examKey.p2[q]) || ['Đ', 'S', 'Đ', 'S'];
      for (let s = 0; s < 4; s++) {
        const val = (q === 1 && s === 3) ? (keyQ[s] === 'Đ' ? 'S' : 'Đ') : keyQ[s];
        fillCircle(val === 'Đ' ? qDef.cols[0] : qDef.cols[1], qDef.rows[s], br, '#1a1a22');
      }
    }

    const p3Count = Math.min(exam.structure.p3Count || 0, (template.p3Questions || []).length);
    for (let q = 0; q < p3Count; q++) {
      const qDef = template.p3Questions[q];
      const keyVal = String((examKey.p3 && examKey.p3[q]) || '').replace(/\./g, ',').slice(0, 4);
      for (let ci = 0; ci < keyVal.length; ci++) {
        const rIdx = P3_SYMBOLS.indexOf(keyVal[ci]);
        if (rIdx >= 0 && qDef.rows[rIdx] !== undefined) fillCircle(qDef.cols[ci], qDef.rows[rIdx], br * 0.9, '#1a1a22');
      }
    }
    return c;
  }

  window.HKNOMR = { P3_SYMBOLS, computeHomography, projectPoint, detectCornerMarkers, analyzeSheet, drawOverlay, renderDemoFilledOnTemplate };
})();
