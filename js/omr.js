(function () {
  const P3_SYMBOLS = ['-', ',', '0', '1', '2', '3', '4', '5', '6', '7', '8', '9'];

  function computeHomographyMap(srcPts, dstPts) {
    const A = [], B = [];
    for (let i = 0; i < 4; i++) {
      const u = srcPts[i].x !== undefined ? srcPts[i].x : srcPts[i][0];
      const v = srcPts[i].y !== undefined ? srcPts[i].y : srcPts[i][1];
      const x = dstPts[i].x !== undefined ? dstPts[i].x : dstPts[i][0];
      const y = dstPts[i].y !== undefined ? dstPts[i].y : dstPts[i][1];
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

  function computeHomography(dstPts) {
    return computeHomographyMap([[0, 0], [1, 0], [1, 1], [0, 1]], dstPts);
  }

  function projectPoint(H, u, v) {
    const d = H[6] * u + H[7] * v + H[8];
    return {
      x: (H[0] * u + H[1] * v + H[2]) / (d || 1),
      y: (H[3] * u + H[4] * v + H[5]) / (d || 1)
    };
  }

  function orderQuadCorners(pts) {
    if (!pts || pts.length !== 4) return pts;
    const cx = (pts[0].x + pts[1].x + pts[2].x + pts[3].x) / 4;
    const cy = (pts[0].y + pts[1].y + pts[2].y + pts[3].y) / 4;
    const sorted = [...pts].sort((a, b) => Math.atan2(a.y - cy, a.x - cx) - Math.atan2(b.y - cy, b.x - cx));
    let tlIdx = 0, bestSum = Infinity;
    sorted.forEach((p, idx) => {
      const s = p.x + p.y;
      if (s < bestSum) { bestSum = s; tlIdx = idx; }
    });
    return [
      sorted[tlIdx],
      sorted[(tlIdx + 1) % 4],
      sorted[(tlIdx + 2) % 4],
      sorted[(tlIdx + 3) % 4]
    ];
  }

  function quadArea(q) {
    let a = 0;
    for (let i = 0; i < 4; i++) {
      const p1 = q[i], p2 = q[(i + 1) % 4];
      a += p1.x * p2.y - p2.x * p1.y;
    }
    return Math.abs(a) * 0.5;
  }

  function isConvexQuad(q) {
    let sign = 0;
    for (let i = 0; i < 4; i++) {
      const a = q[i], b = q[(i + 1) % 4], c = q[(i + 2) % 4];
      const cross = (b.x - a.x) * (c.y - b.y) - (b.y - a.y) * (c.x - b.x);
      if (Math.abs(cross) < 1e-3) return false;
      const s = cross > 0 ? 1 : -1;
      if (sign === 0) sign = s;
      else if (sign !== s) return false;
    }
    return true;
  }

  function estimateTiltDeg(corners) {
    if (!corners || corners.length !== 4) return 0;
    const aTop = Math.atan2(corners[1].y - corners[0].y, corners[1].x - corners[0].x) * 180 / Math.PI;
    const aBot = Math.atan2(corners[2].y - corners[3].y, corners[2].x - corners[3].x) * 180 / Math.PI;
    return Math.round(((aTop + aBot) / 2) * 10) / 10;
  }

  function linspace(a, b, n) {
    if (n <= 1) return [(a + b) / 2];
    const out = [];
    for (let i = 0; i < n; i++) out.push(a + ((b - a) * i) / (n - 1));
    return out;
  }

  function cluster1D(vals, eps, minCnt = 2) {
    if (!vals || !vals.length) return [];
    const sorted = [...vals].sort((a, b) => a - b);
    const groups = [[sorted[0]]];
    for (let i = 1; i < sorted.length; i++) {
      if (sorted[i] - groups[groups.length - 1][groups[groups.length - 1].length - 1] <= eps) {
        groups[groups.length - 1].push(sorted[i]);
      } else {
        groups.push([sorted[i]]);
      }
    }
    return groups
      .filter((g) => g.length >= minCnt)
      .map((g) => ({ val: g.reduce((s, x) => s + x, 0) / g.length, count: g.length }));
  }

  // Trích xuất tất cả ô vuông đen định vị (Fiducial Markers) bằng ảnh tích phân thích nghi
  function extractSquareCandidates(gray, ii, sw, sh, scale, offsetDiff, maxDarkGray) {
    const iw = sw + 1;
    const rad = Math.max(12, Math.round(sw * 0.042));
    const bin = new Uint8Array(sw * sh);
    for (let y = 0; y < sh; y++) {
      const y0 = Math.max(0, y - rad), y1 = Math.min(sh - 1, y + rad);
      const r0 = y0 * iw, r1 = (y1 + 1) * iw, rowOff = y * sw;
      for (let x = 0; x < sw; x++) {
        const x0 = Math.max(0, x - rad), x1 = Math.min(sw - 1, x + rad);
        const area = (x1 - x0 + 1) * (y1 - y0 + 1);
        const mean = (ii[r1 + x1 + 1] - ii[r0 + x1 + 1] - ii[r1 + x0] + ii[r0 + x0]) / area;
        bin[rowOff + x] = (gray[rowOff + x] < mean - offsetDiff && gray[rowOff + x] < maxDarkGray) ? 1 : 0;
      }
    }

    const visited = new Uint8Array(sw * sh);
    const candidates = [];
    const minSide = Math.max(5, Math.round(sw * 0.009));
    const maxSide = Math.max(26, Math.round(sw * 0.068));
    const queue = new Int32Array(sw * sh);

    for (let y = 1; y < sh - 1; y++) {
      for (let x = 1; x < sw - 1; x++) {
        const p = y * sw + x;
        if (!bin[p] || visited[p]) continue;
        let qh = 0, qt = 0;
        queue[qt++] = p; visited[p] = 1;
        let minX = x, maxX = x, minY = y, maxY = y, area = 0, sumX = 0, sumY = 0, sumGray = 0;
        while (qh < qt) {
          const cur = queue[qh++];
          const cy = Math.floor(cur / sw), cx = cur - cy * sw;
          area++;
          sumX += cx; sumY += cy; sumGray += gray[cur];
          if (cx < minX) minX = cx; if (cx > maxX) maxX = cx;
          if (cy < minY) minY = cy; if (cy > maxY) maxY = cy;
          if (area > maxSide * maxSide * 2.2) break;
          for (const nb of [cur - 1, cur + 1, cur - sw, cur + sw]) {
            if (nb >= 0 && nb < sw * sh && bin[nb] && !visited[nb]) { visited[nb] = 1; queue[qt++] = nb; }
          }
        }
        const bw = maxX - minX + 1, bh = maxY - minY + 1;
        if (bw >= minSide && bw <= maxSide && bh >= minSide && bh <= maxSide) {
          const aspect = bw / bh;
          const fill = area / (bw * bh);
          if (aspect >= 0.60 && aspect <= 1.65 && fill >= 0.52) {
            const cx = sumX / area, cy = sumY / area;
            const pad = Math.max(4, Math.round(Math.max(bw, bh) * 0.48));
            let whiteVotes = 0, ringChecks = 0;
            const meanIn = sumGray / area;
            const probePts = [
              [cx, minY - pad], [cx, maxY + pad], [minX - pad, cy], [maxX + pad, cy],
              [minX - pad * 0.7, minY - pad * 0.7], [maxX + pad * 0.7, minY - pad * 0.7],
              [maxX + pad * 0.7, maxY + pad * 0.7], [minX - pad * 0.7, maxY + pad * 0.7]
            ];
            for (const [rx, ry] of probePts) {
              const ix = Math.round(rx), iy = Math.round(ry);
              if (ix >= 0 && ix < sw && iy >= 0 && iy < sh) {
                ringChecks++;
                if (gray[iy * sw + ix] > Math.max(120, meanIn + 40)) whiteVotes++;
              }
            }
            if (ringChecks >= 3 && whiteVotes >= Math.ceil(ringChecks * 0.5)) {
              candidates.push({
                x: cx / scale, y: cy / scale,
                area: area / (scale * scale),
                relX: cx / sw, relY: cy / sh,
                fill, meanIn
              });
            }
          }
        }
      }
    }
    return candidates;
  }

  function interiorAngleDeg(a, b, c) {
    const v1x = a.x - b.x, v1y = a.y - b.y;
    const v2x = c.x - b.x, v2y = c.y - b.y;
    const n1 = Math.hypot(v1x, v1y), n2 = Math.hypot(v2x, v2y);
    if (n1 < 1e-6 || n2 < 1e-6) return 0;
    const cosv = Math.max(-1, Math.min(1, (v1x * v2x + v1y * v2y) / (n1 * n2)));
    return Math.acos(cosv) * 180 / Math.PI;
  }

  // Trích xuất ô vuông đen có lọc độ bão hòa (loại nhiễu bút màu/nét vẽ màu) và trả về thông số chất lượng
  function extractCleanSquareCandidates(imageData, W, H, maxScanDim = 820) {
    const data = imageData.data;
    const scale = Math.min(1, maxScanDim / Math.max(W, H));
    const sw = Math.max(120, Math.round(W * scale));
    const sh = Math.max(120, Math.round(H * scale));

    const gray = new Float32Array(sw * sh);
    const lowSat = new Uint8Array(sw * sh);
    for (let y = 0; y < sh; y++) {
      const sy = Math.min(H - 1, Math.floor(y / scale));
      const rOff = sy * W, dOff = y * sw;
      for (let x = 0; x < sw; x++) {
        const sx = Math.min(W - 1, Math.floor(x / scale));
        const idx = (rOff + sx) * 4;
        const r = data[idx], g = data[idx + 1], b = data[idx + 2];
        gray[dOff + x] = 0.299 * r + 0.587 * g + 0.114 * b;
        const mx = r > g ? (r > b ? r : b) : (g > b ? g : b);
        const mn = r < g ? (r < b ? r : b) : (g < b ? g : b);
        lowSat[dOff + x] = (mx - mn) < 62 ? 1 : 0;
      }
    }

    const iw = sw + 1;
    const ii = new Float64Array(iw * (sh + 1));
    for (let y = 0; y < sh; y++) {
      let rs = 0;
      const gOff = y * sw, cR = (y + 1) * iw, pR = y * iw;
      for (let x = 0; x < sw; x++) { rs += gray[gOff + x]; ii[cR + x + 1] = ii[pR + x + 1] + rs; }
    }

    function runPass(offsetDiff, maxDarkGray, requireLowSat) {
      const rad = Math.max(12, Math.round(sw * 0.042));
      const bin = new Uint8Array(sw * sh);
      for (let y = 0; y < sh; y++) {
        const y0 = Math.max(0, y - rad), y1 = Math.min(sh - 1, y + rad);
        const r0 = y0 * iw, r1 = (y1 + 1) * iw, rowOff = y * sw;
        for (let x = 0; x < sw; x++) {
          const x0 = Math.max(0, x - rad), x1 = Math.min(sw - 1, x + rad);
          const area = (x1 - x0 + 1) * (y1 - y0 + 1);
          const mean = (ii[r1 + x1 + 1] - ii[r0 + x1 + 1] - ii[r1 + x0] + ii[r0 + x0]) / area;
          const p = rowOff + x;
          bin[p] = (gray[p] < mean - offsetDiff && gray[p] < maxDarkGray && (!requireLowSat || lowSat[p])) ? 1 : 0;
        }
      }

      const visited = new Uint8Array(sw * sh);
      const candidates = [];
      const minSide = Math.max(5, Math.round(sw * 0.0085));
      const maxSide = Math.max(26, Math.round(sw * 0.065));
      const queue = new Int32Array(sw * sh);

      for (let y = 1; y < sh - 1; y++) {
        for (let x = 1; x < sw - 1; x++) {
          const p = y * sw + x;
          if (!bin[p] || visited[p]) continue;
          let qh = 0, qt = 0;
          queue[qt++] = p; visited[p] = 1;
          let minX = x, maxX = x, minY = y, maxY = y, area = 0, sumX = 0, sumY = 0, sumGray = 0;
          while (qh < qt) {
            const cur = queue[qh++];
            const cy = Math.floor(cur / sw), cx = cur - cy * sw;
            area++; sumX += cx; sumY += cy; sumGray += gray[cur];
            if (cx < minX) minX = cx; if (cx > maxX) maxX = cx;
            if (cy < minY) minY = cy; if (cy > maxY) maxY = cy;
            if (area > maxSide * maxSide * 2.2) break;
            for (const nb of [cur - 1, cur + 1, cur - sw, cur + sw]) {
              if (nb >= 0 && nb < sw * sh && bin[nb] && !visited[nb]) { visited[nb] = 1; queue[qt++] = nb; }
            }
          }
          const bw = maxX - minX + 1, bh = maxY - minY + 1;
          if (bw >= minSide && bw <= maxSide && bh >= minSide && bh <= maxSide) {
            const aspect = bw / bh;
            const fill = area / (bw * bh);
            if (aspect >= 0.62 && aspect <= 1.62 && fill >= 0.54) {
              const cx = sumX / area, cy = sumY / area;
              const pad = Math.max(4, Math.round(Math.max(bw, bh) * 0.48));
              let whiteVotes = 0, ringChecks = 0;
              const meanIn = sumGray / area;
              const probePts = [
                [cx, minY - pad], [cx, maxY + pad], [minX - pad, cy], [maxX + pad, cy],
                [minX - pad * 0.7, minY - pad * 0.7], [maxX + pad * 0.7, minY - pad * 0.7],
                [maxX + pad * 0.7, maxY + pad * 0.7], [minX - pad * 0.7, maxY + pad * 0.7]
              ];
              for (const [rx, ry] of probePts) {
                const ix = Math.round(rx), iy = Math.round(ry);
                if (ix >= 0 && ix < sw && iy >= 0 && iy < sh) {
                  ringChecks++;
                  if (gray[iy * sw + ix] > Math.max(122, meanIn + 40)) whiteVotes++;
                }
              }
              if (ringChecks >= 3 && whiteVotes >= Math.ceil(ringChecks * 0.5)) {
                candidates.push({
                  x: cx / scale, y: cy / scale,
                  area: area / (scale * scale),
                  relX: cx / sw, relY: cy / sh,
                  fill, meanIn
                });
              }
            }
          }
        }
      }
      return candidates;
    }

    // Luôn chạy và GỘP cả Pass 1 (nghiêm ngặt) và Pass 2 (bắt góc ngoài hơi nhạt sáng), khử trùng bán kính 14px
    // Khắc phục triệt để lỗi phiếu 8 mốc đen bị rớt 1 góc ngoài trên ảnh chụp camera iPhone/Android!
    const p1 = runPass(28, 140, true);
    const p2 = runPass(17, 168, false);
    const candidates = [...p1];
    const dedupDist = Math.max(10, 14 / Math.max(0.25, scale));
    for (const c2 of p2) {
      const dup = candidates.some((c1) => Math.hypot(c1.x - c2.x, c1.y - c2.y) <= dedupDist);
      if (!dup) candidates.push(c2);
    }
    return { candidates, gray, sw, sh, scale };
  }

  // BỘ DÒ 4 GÓC ĐEN ĐA GIẢ THUYẾT (Large-Anchor Tier + Rectangularity 64°-116° + Rotated Extremes x±y)
  // Khắc phục triệt để lỗi bắt nhầm dòng chữ tiêu đề đầu phiếu hoặc chấm nhỏ giữa phiếu khi chụp nghiêng trái/phải/trên/dưới!
  function detectCornerMarkers(imageData, W, H, template, maxScanDim = 820) {
    const { candidates, gray, sw, sh, scale } = extractCleanSquareCandidates(imageData, W, H, maxScanDim);
    const defRel = (template && template.defaultRelCorners) || [
      { x: 0.05, y: 0.05 }, { x: 0.95, y: 0.05 }, { x: 0.95, y: 0.95 }, { x: 0.05, y: 0.95 }
    ];
    const defPts = defRel.map((p) => ({ x: p.x * W, y: p.y * H }));
    const imgArea = W * H;

    // Sắp xếp theo chất lượng ô vuông đen đặc (diện tích * fill^2) để tách riêng tầng 4-8 ô vuông góc LỚN nhất!
    const ranked = [...candidates].sort((a, b) => (b.area * b.fill * b.fill) - (a.area * a.fill * a.fill));
    const scoredQuads = [];

    if (ranked.length >= 4) {
      const refArea = ranked[Math.min(3, ranked.length - 1)].area;
      let anchorPool = ranked.filter((c) => c.area >= refArea * 0.45).slice(0, 20);
      if (anchorPool.length < 4) anchorPool = ranked.slice(0, 20);

      // Lấy các điểm cực trị theo 4 hướng đường chéo (x+y, x-y) -> hoạt động tốt ngay cả khi phiếu xoay nghiêng ±35°!
      const topK = (pool, keyFn, k = 6) => [...pool].sort((a, b) => keyFn(a) - keyFn(b)).slice(0, k);
      const tlPool = topK(anchorPool, (c) => c.relX + c.relY, 6);
      const trPool = topK(anchorPool, (c) => (1 - c.relX) + c.relY, 6);
      const brPool = topK(anchorPool, (c) => (1 - c.relX) + (1 - c.relY), 6);
      const blPool = topK(anchorPool, (c) => c.relX + (1 - c.relY), 6);

      const seenKeys = new Set();
      for (const cA of tlPool) {
        for (const cB of trPool) {
          if (cB === cA) continue;
          for (const cC of brPool) {
            if (cC === cA || cC === cB) continue;
            for (const cD of blPool) {
              if (cD === cA || cD === cB || cD === cC) continue;
              const q = orderQuadCorners([cA, cB, cC, cD]);
              if (!isConvexQuad(q)) continue;

              const key = q.map((p) => `${Math.round(p.x / 6)},${Math.round(p.y / 6)}`).join('|');
              if (seenKeys.has(key)) continue;
              seenKeys.add(key);

              // Kiểm tra độ vuông góc cả 4 góc (64°..116°): loại bỏ hoàn toàn các tứ giác méo vẹo như ảnh 2!
              const angs = [
                interiorAngleDeg(q[3], q[0], q[1]),
                interiorAngleDeg(q[0], q[1], q[2]),
                interiorAngleDeg(q[1], q[2], q[3]),
                interiorAngleDeg(q[2], q[3], q[0])
              ];
              if (angs.some((ang) => ang < 64 || ang > 116)) continue;

              const areaQ = quadArea(q);
              if (areaQ < imgArea * 0.09) continue;

              const wTop = Math.hypot(q[1].x - q[0].x, q[1].y - q[0].y);
              const wBot = Math.hypot(q[2].x - q[3].x, q[2].y - q[3].y);
              const hLeft = Math.hypot(q[3].x - q[0].x, q[3].y - q[0].y);
              const hRight = Math.hypot(q[2].x - q[1].x, q[2].y - q[1].y);
              if (wTop < W * 0.24 || wBot < W * 0.24 || hLeft < H * 0.24 || hRight < H * 0.24) continue;

              const wSym = Math.max(wTop, wBot) / Math.max(1, Math.min(wTop, wBot));
              const hSym = Math.max(hLeft, hRight) / Math.max(1, Math.min(hLeft, hRight));
              if (wSym > 1.42 || hSym > 1.42) continue;

              const areas = [cA.area, cB.area, cC.area, cD.area];
              const sizeRatio = Math.max(...areas) / Math.max(1, Math.min(...areas));
              if (sizeRatio > 2.8) continue;

              const avgFill = (cA.fill + cB.fill + cC.fill + cD.fill) / 4;
              const avgAreaNorm = (areas[0] + areas[1] + areas[2] + areas[3]) / (4 * Math.max(1, refArea));
              const angErr = (Math.abs(angs[0] - 90) + Math.abs(angs[1] - 90) + Math.abs(angs[2] - 90) + Math.abs(angs[3] - 90)) / 90;
              const ratio = ((wTop + wBot) * 0.5) / Math.max(1, (hLeft + hRight) * 0.5);
              // Chấp nhận cả phiếu đứng (~0.68) lẫn phiếu nằm ngang bị xoay 90° (~1.45)
              const ratioErr = Math.min(Math.abs(ratio - 0.68), Math.abs(ratio - 1.45));

              const maxAngDev = Math.max(
                Math.abs(angs[0] - 90), Math.abs(angs[1] - 90),
                Math.abs(angs[2] - 90), Math.abs(angs[3] - 90)
              );
              const score =
                (areaQ / imgArea) * 4.6 +
                Math.min(1.3, avgAreaNorm) * 2.2 +
                avgFill * 1.8 -
                angErr * 7.5 -
                ratioErr * 2.4 -
                (wSym - 1) * 4.5 -
                (hSym - 1) * 4.5 -
                Math.log(sizeRatio) * 1.3;

              scoredQuads.push({
                corners: q.map((p) => ({ x: p.x, y: p.y })),
                score,
                ratio,
                maxAngDev,
                angs,
                isLandscape: ratio > 1.15
              });
            }
          }
        }
      }
    }

    if (scoredQuads.length) {
      scoredQuads.sort((a, b) => b.score - a.score);
      const best = scoredQuads[0];
      const altList = scoredQuads.slice(1, 5).map((x) => x.corners);
      // Nếu tứ giác #1 có góc lệch > 10° so với 90° (nghi ngờ 1 góc bị dính mốc phụ bên trong),
      // tự động sinh thêm ứng viên hình bình hành hoàn thiện từ 3 góc vuông chuẩn để kiểm chứng đa giả thuyết!
      if ((best.maxAngDev || 0) > 10 && best.corners && best.corners.length === 4) {
        const c = best.corners;
        for (let skip = 0; skip < 4; skip++) {
          const p0 = skip === 0 ? { x: c[3].x + (c[1].x - c[2].x), y: c[3].y + (c[1].y - c[2].y) } : c[0];
          const p1 = skip === 1 ? { x: c[0].x + (c[2].x - c[3].x), y: c[0].y + (c[2].y - c[3].y) } : c[1];
          const p2 = skip === 2 ? { x: c[1].x + (c[3].x - c[0].x), y: c[1].y + (c[3].y - c[0].y) } : c[2];
          const p3 = skip === 3 ? { x: c[0].x + (c[2].x - c[1].x), y: c[0].y + (c[2].y - c[1].y) } : c[3];
          const candQ = [p0, p1, p2, p3];
          if (candQ.every((pt) => pt.x >= -W * 0.05 && pt.x <= W * 1.05 && pt.y >= -H * 0.05 && pt.y <= H * 1.05) && isConvexQuad(candQ)) {
            altList.push(candQ);
          }
        }
      }
      return {
        corners: best.corners,
        altQuads: altList.slice(0, 6),
        method: '4-corners',
        hits: 4,
        isLandscape: best.isLandscape,
        tiltDeg: estimateTiltDeg(best.corners),
        allCandidates: candidates
      };
    }

    // Nội suy 3 góc đen lớn nhất khi thiếu 1 góc
    const topLarge = ranked.slice(0, 12);
    const pickNear = (fn) => {
      const p = topLarge.filter(fn);
      return p.length ? { x: p[0].x, y: p[0].y } : null;
    };
    const tl = pickNear((c) => c.relX < 0.45 && c.relY < 0.45);
    const tr = pickNear((c) => c.relX > 0.55 && c.relY < 0.45);
    const br = pickNear((c) => c.relX > 0.55 && c.relY > 0.55);
    const bl = pickNear((c) => c.relX < 0.45 && c.relY > 0.55);
    const hits = [tl, tr, br, bl].filter(Boolean).length;

    if (hits === 3) {
      const q3 = orderQuadCorners([
        tl || { x: bl.x + (tr.x - br.x), y: bl.y + (tr.y - br.y) },
        tr || { x: tl.x + (br.x - bl.x), y: tl.y + (br.y - bl.y) },
        br || { x: tr.x + (bl.x - tl.x), y: tr.y + (bl.y - tl.y) },
        bl || { x: tl.x + (br.x - tr.x), y: tl.y + (br.y - tr.y) }
      ]);
      const wt = Math.hypot(q3[1].x - q3[0].x, q3[1].y - q3[0].y);
      const hl = Math.hypot(q3[3].x - q3[0].x, q3[3].y - q3[0].y);
      return { corners: q3, altQuads: [], method: '3-corners-flex', hits: 3, isLandscape: wt > hl * 1.15, tiltDeg: estimateTiltDeg(q3), allCandidates: candidates };
    }

    // Dò biên giấy sáng nếu phiếu không có ô vuông đen
    let tlP = null, trP = null, brP = null, blP = null;
    let minSum = Infinity, maxSum = -Infinity, minDiff = Infinity, maxDiff = -Infinity;
    let brightCnt = 0;
    for (let y = 4; y < sh - 4; y += 2) {
      for (let x = 4; x < sw - 4; x += 2) {
        if (gray[y * sw + x] > 165) {
          brightCnt++;
          const sum = x + y, diff = x - y;
          if (sum < minSum) { minSum = sum; tlP = { x: x / scale, y: y / scale }; }
          if (sum > maxSum) { maxSum = sum; brP = { x: x / scale, y: y / scale }; }
          if (diff > maxDiff) { maxDiff = diff; trP = { x: x / scale, y: y / scale }; }
          if (diff < minDiff) { minDiff = diff; blP = { x: x / scale, y: y / scale }; }
        }
      }
    }
    if (brightCnt > 250 && tlP && trP && brP && blP) {
      const paperQuad = orderQuadCorners([tlP, trP, brP, blP]);
      if (isConvexQuad(paperQuad) && quadArea(paperQuad) > imgArea * 0.22) {
        const Hpaper = computeHomography(paperQuad);
        const mapped = defRel.map((r) => projectPoint(Hpaper, r.x, r.y));
        const wt = Math.hypot(mapped[1].x - mapped[0].x, mapped[1].y - mapped[0].y);
        const hl = Math.hypot(mapped[3].x - mapped[0].x, mapped[3].y - mapped[0].y);
        return { corners: mapped, altQuads: [], method: 'paper-flex', hits, isLandscape: wt > hl * 1.15, tiltDeg: estimateTiltDeg(mapped), allCandidates: candidates };
      }
    }
    return { corners: defPts, altQuads: [], method: 'manual-adjust', hits, isLandscape: false, tiltDeg: 0, allCandidates: candidates };
  }

  // Kiểm tra nhanh xem phiếu đã nắn phẳng có bị lộn ngược 180° không (dựa vào mật độ vòng tròn phần dưới vs phần trên)
  function isWarpedSheetUpsideDown(warp) {
    if (!warp || !warp.gray) return false;
    const { gray, RW, RH, padX, padY, innerW, innerH } = warp;
    // Trên phiếu chuẩn (BGD/QM/TNMaker/Trung cấp), phần đầu (v: 0.04..0.28) bên trái (u: 0.05..0.55) là ô chữ/khoảng trắng,
    // còn phần cuối (v: 0.72..0.95) bên trái & giữa là mật độ ô tròn Phần III rất cao!
    let topLeftDark = 0, botRightDark = 0, botLeftDark = 0, topRightDark = 0;
    const step = 3;
    for (let y = padY + Math.round(innerH * 0.06); y < padY + Math.round(innerH * 0.26); y += step) {
      const row = y * RW;
      for (let x = padX + Math.round(innerW * 0.08); x < padX + Math.round(innerW * 0.50); x += step) {
        if (gray[row + x] < 165) topLeftDark++;
      }
      for (let x = padX + Math.round(innerW * 0.68); x < padX + Math.round(innerW * 0.96); x += step) {
        if (gray[row + x] < 165) topRightDark++;
      }
    }
    for (let y = padY + Math.round(innerH * 0.74); y < padY + Math.round(innerH * 0.94); y += step) {
      const row = y * RW;
      for (let x = padX + Math.round(innerW * 0.08); x < padX + Math.round(innerW * 0.50); x += step) {
        if (gray[row + x] < 165) botLeftDark++;
      }
      for (let x = padX + Math.round(innerW * 0.68); x < padX + Math.round(innerW * 0.96); x += step) {
        if (gray[row + x] < 165) botRightDark++;
      }
    }
    // Nếu bị ngược 180°: vùng đầu-trái (chứa Phần III lộn ngược) dày đặc hơn nhiều vùng cuối-trái (chứa khung Giám khảo lộn ngược),
    // và vùng đầu-phải (vốn là Mã đề) lại thưa hơn vùng cuối-trái!
    return (topLeftDark > botLeftDark * 1.45) && (topLeftDark > topRightDark * 1.25);
  }

  // Tự động xoay ảnh 90°/180° và chọn đúng bộ 4 góc tối ưu nhất (kiểm chứng đa giả thuyết theo độ khớp vòng tròn!)
  function autoOrientAndDetectCorners(sourceCanvas, template, structure) {
    const rotateCanvasDeg = (src, deg) => {
      const c = document.createElement('canvas');
      if (deg === 90 || deg === 270) { c.width = src.height; c.height = src.width; }
      else { c.width = src.width; c.height = src.height; }
      const ctx = c.getContext('2d', { willReadFrequently: true });
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, c.width, c.height);
      ctx.translate(c.width / 2, c.height / 2);
      ctx.rotate(deg * Math.PI / 180);
      ctx.drawImage(src, -src.width / 2, -src.height / 2);
      return c;
    };

    const sctx = sourceCanvas.getContext('2d', { willReadFrequently: true });
    let det = detectCornerMarkers(sctx.getImageData(0, 0, sourceCanvas.width, sourceCanvas.height), sourceCanvas.width, sourceCanvas.height, template);
    let autoRotatedDeg = 0;

    // 1. Nếu ảnh bị chụp nằm ngang (width > height đáng kể hoặc khung 4 góc nằm ngang) -> tự xoay 90° đứng lên!
    if (det.isLandscape || (sourceCanvas.width > sourceCanvas.height * 1.18 && det.method !== '4-corners')) {
      const rot90 = rotateCanvasDeg(sourceCanvas, 90);
      sourceCanvas.width = rot90.width; sourceCanvas.height = rot90.height;
      sourceCanvas.getContext('2d').drawImage(rot90, 0, 0);
      rot90.width = 0; rot90.height = 0;
      det = detectCornerMarkers(sourceCanvas.getContext('2d', { willReadFrequently: true }).getImageData(0, 0, sourceCanvas.width, sourceCanvas.height), sourceCanvas.width, sourceCanvas.height, template);
      autoRotatedDeg = 90;
    }

    // 2. Kiểm tra xem ảnh có bị ngược đầu 180° không -> nếu ngược thì tự lật 180°!
    try {
      const testWarp = warpPerspectiveToStandard(sourceCanvas, det.corners, template);
      const isUpDown = isWarpedSheetUpsideDown(testWarp);
      if (testWarp && testWarp.rectCanvas) { testWarp.rectCanvas.width = 0; testWarp.rectCanvas.height = 0; }
      if (isUpDown) {
        const rot180 = rotateCanvasDeg(sourceCanvas, 180);
        sourceCanvas.width = rot180.width; sourceCanvas.height = rot180.height;
        sourceCanvas.getContext('2d').drawImage(rot180, 0, 0);
        rot180.width = 0; rot180.height = 0;
        det = detectCornerMarkers(sourceCanvas.getContext('2d', { willReadFrequently: true }).getImageData(0, 0, sourceCanvas.width, sourceCanvas.height), sourceCanvas.width, sourceCanvas.height, template);
        autoRotatedDeg = (autoRotatedDeg + 180) % 360;
      }
    } catch (_) {}

    // 3. Kiểm chứng đa giả thuyết (Multi-Hypothesis): nếu bộ góc #1 có độ khớp ô tròn thấp (< 50%), tự thử các bộ góc dự phòng!
    if (det.altQuads && det.altQuads.length) {
      try {
        const p1Cnt = (structure && structure.p1Count) || 40;
        const evalQuad = (q) => {
          const w = warpPerspectiveToStandard(sourceCanvas, q, template);
          const geo = resolveActiveGeometry(w, template, { p1Count: p1Cnt }, true);
          if (w && w.rectCanvas) { w.rectCanvas.width = 0; w.rectCanvas.height = 0; }
          return geo.fitScore || 0;
        };
        let bestCorners = det.corners;
        let bestFit = evalQuad(det.corners);
        if (bestFit < 80) {
          for (const aq of det.altQuads) {
            const f = evalQuad(aq);
            if (f > bestFit + 6) {
              bestFit = f;
              bestCorners = aq;
            }
          }
        }
        det.corners = bestCorners;
      } catch (_) {}
    }

    det.autoRotatedDeg = autoRotatedDeg;
    return det;
  }

  // NẮN PHẲNG PHỐI CẢNH THỰC (True Perspective Dewarp)
  function warpPerspectiveToStandard(sourceCanvas, corners, template) {
    const defRel = (template && template.defaultRelCorners) || [
      { x: 0.05, y: 0.05 }, { x: 0.95, y: 0.05 }, { x: 0.95, y: 0.95 }, { x: 0.05, y: 0.95 }
    ];
    const spanRelX = Math.max(0.4, (defRel[1].x - defRel[0].x));
    const spanRelY = Math.max(0.4, (defRel[3].y - defRel[0].y));
    const aspectHOverW = (spanRelY * 1264) / (spanRelX * 893);

    const innerW = 1040;
    const innerH = Math.round(innerW * Math.max(1.15, Math.min(1.65, aspectHOverW)));
    const padX = 46, padY = 46;
    const RW = innerW + padX * 2;
    const RH = innerH + padY * 2;

    const rectCorners = [
      { x: padX, y: padY },
      { x: padX + innerW, y: padY },
      { x: padX + innerW, y: padY + innerH },
      { x: padX, y: padY + innerH }
    ];

    const sW = sourceCanvas.width, sH = sourceCanvas.height;
    const sData = sourceCanvas.getContext('2d', { willReadFrequently: true }).getImageData(0, 0, sW, sH).data;
    const rectCanvas = document.createElement('canvas');
    rectCanvas.width = RW; rectCanvas.height = RH;
    const rCtx = rectCanvas.getContext('2d', { willReadFrequently: true });
    const outImg = rCtx.createImageData(RW, RH);
    const dst = outImg.data;
    const gray = new Float32Array(RW * RH);

    if (!corners || corners.length !== 4 || !isFinite(corners[0].x) || !isFinite(corners[2].y)) {
      throw new Error('Tọa độ 4 góc phiếu không hợp lệ.');
    }
    const Hinv = computeHomographyMap(rectCorners, corners);
    const h0 = Hinv[0], h1 = Hinv[1], h2 = Hinv[2];
    const h3 = Hinv[3], h4 = Hinv[4], h5 = Hinv[5];
    const h6 = Hinv[6], h7 = Hinv[7], h8 = Hinv[8];
    const sW1 = sW - 1, sH1 = sH - 1;

    for (let y = 0; y < RH; y++) {
      let nx = h1 * y + h2;
      let ny = h4 * y + h5;
      let nd = h7 * y + h8;
      const rowOff = y * RW;
      for (let x = 0; x < RW; x++) {
        const invD = 1 / (nd || 1e-12);
        const sx = nx * invD;
        const sy = ny * invD;
        nx += h0; ny += h3; nd += h6;

        const dIdx = (rowOff + x) * 4;
        if (sx >= 0 && sx < sW1 && sy >= 0 && sy < sH1) {
          const x0 = sx | 0, y0 = sy | 0;
          const fx = sx - x0, fy = sy - y0;
          const fx1 = 1 - fx, fy1 = 1 - fy;
          const w00 = fx1 * fy1, w10 = fx * fy1, w01 = fx1 * fy, w11 = fx * fy;

          const i00 = (y0 * sW + x0) * 4;
          const i10 = i00 + 4;
          const i01 = i00 + sW * 4;
          const i11 = i01 + 4;

          const r = sData[i00] * w00 + sData[i10] * w10 + sData[i01] * w01 + sData[i11] * w11;
          const g = sData[i00 + 1] * w00 + sData[i10 + 1] * w10 + sData[i01 + 1] * w01 + sData[i11 + 1] * w11;
          const b = sData[i00 + 2] * w00 + sData[i10 + 2] * w10 + sData[i01 + 2] * w01 + sData[i11 + 2] * w11;

          dst[dIdx] = r; dst[dIdx + 1] = g; dst[dIdx + 2] = b; dst[dIdx + 3] = 255;
          gray[rowOff + x] = 0.299 * r + 0.587 * g + 0.114 * b;
        } else {
          dst[dIdx] = 248; dst[dIdx + 1] = 248; dst[dIdx + 2] = 248; dst[dIdx + 3] = 255;
          gray[rowOff + x] = 248;
        }
      }
    }
    rCtx.putImageData(outImg, 0, 0);
    return { rectCanvas, rectCorners, gray, RW, RH, padX, padY, innerW, innerH, Hinv };
  }

  // Phát hiện các ô vuông đen nội bộ trên ảnh đã nắn phẳng (tối ưu bộ nhớ, không cấp phát thừa)
  function detectFlatInternalFiducials(gray, RW, RH) {
    const sc = 0.5;
    const sw = Math.round(RW * sc), sh = Math.round(RH * sc);
    const g2 = new Float32Array(sw * sh);
    for (let y = 0; y < sh; y++) {
      const sy = Math.min(RH - 1, Math.round(y / sc));
      for (let x = 0; x < sw; x++) {
        const sx = Math.min(RW - 1, Math.round(x / sc));
        g2[y * sw + x] = gray[sy * RW + sx];
      }
    }
    const iw2 = sw + 1;
    const ii2 = new Float64Array(iw2 * (sh + 1));
    for (let y = 0; y < sh; y++) {
      let rs = 0;
      const gOff = y * sw, cR = (y + 1) * iw2, pR = y * iw2;
      for (let x = 0; x < sw; x++) { rs += g2[gOff + x]; ii2[cR + x + 1] = ii2[pR + x + 1] + rs; }
    }
    return extractSquareCandidates(g2, ii2, sw, sh, sc, 34, 115);
  }

  // Đánh giá xem tọa độ mẫu hiện tại có thực sự khớp lên các vòng tròn in trên phiếu không (0..1)
  function measureBubbleRingScore(gray, RW, RH, cx, cy, rNorm) {
    const rRing = Math.max(3.5, rNorm * 1.05);
    const rOut = Math.max(5.5, rNorm * 1.58);
    if (cx - rOut < 2 || cx + rOut >= RW - 2 || cy - rOut < 2 || cy + rOut >= RH - 2) return 0;
    let ringSum = 0, outSum = 0, inSum = 0;
    for (let k = 0; k < 8; k++) {
      const a = (k * Math.PI) / 4;
      const ca = Math.cos(a), sa = Math.sin(a);
      const rx = Math.round(cx + ca * rRing), ry = Math.round(cy + sa * rRing);
      const ox = Math.round(cx + ca * rOut), oy = Math.round(cy + sa * rOut);
      const ix = Math.round(cx + ca * (rRing * 0.4)), iy = Math.round(cy + sa * (rRing * 0.4));
      ringSum += gray[ry * RW + rx];
      outSum += gray[oy * RW + ox];
      inSum += gray[iy * RW + ix];
    }
    const vOut = outSum / 8, vRing = ringSum / 8, vIn = inSum / 8;
    // Ô tròn thật (tô hoặc chưa tô): viền vòng tròn tối hơn rõ rệt nền ngoài, hoặc cả bên trong tối hơn nền ngoài
    return Math.max(vOut - vRing, (vOut - vIn) * 0.85);
  }

  // Kiểm tra vòng tròn thực thụ (tối thiểu 5/8 hướng đều tối hơn nền ngoài -> loại bỏ văn bản in thường như "Thí sinh lưu ý"!)
  function isTruePrintedCircle(gray, RW, RH, cx, cy, rNorm) {
    const rRing = Math.max(3.5, rNorm * 1.05);
    const rOut = Math.max(5.5, rNorm * 1.58);
    if (cx - rOut < 2 || cx + rOut >= RW - 2 || cy - rOut < 2 || cy + rOut >= RH - 2) return false;
    let outSum = 0, ringDarkVotes = 0, inSum = 0;
    const ringVals = [];
    for (let k = 0; k < 8; k++) {
      const a = (k * Math.PI) / 4;
      const ca = Math.cos(a), sa = Math.sin(a);
      const rx = Math.round(cx + ca * rRing), ry = Math.round(cy + sa * rRing);
      const ox = Math.round(cx + ca * rOut), oy = Math.round(cy + sa * rOut);
      const ix = Math.round(cx + ca * (rRing * 0.42)), iy = Math.round(cy + sa * (rRing * 0.42));
      const vR = gray[ry * RW + rx];
      ringVals.push(vR);
      outSum += gray[oy * RW + ox];
      inSum += gray[iy * RW + ix];
    }
    const vOut = outSum / 8;
    const vIn = inSum / 8;
    for (let k = 0; k < 8; k++) {
      if (vOut - ringVals[k] >= 12) ringDarkVotes++;
    }
    // Hoặc là vòng tròn rỗng đều (ít nhất 5/8 hướng có viền tối), hoặc là vòng tròn đã tô kín đậm
    return ringDarkVotes >= 5 || (vOut - vIn >= 38 && ringDarkVotes >= 4);
  }

  function evaluateTemplateFit(gray, RW, RH, padX, padY, innerW, innerH, tpl, p1Count) {
    const br = Math.max(4.5, (tpl.bubbleR || 0.0074) * innerW * 0.85);
    const coords = window.HKNTemplates.getPart1QuestionCoords(tpl, Math.min(p1Count || 40, tpl.maxP1 || 40));
    if (!coords.length) return 0;
    const step = Math.max(1, Math.floor(coords.length / 24));
    const sample = [];
    for (let i = 0; i < coords.length; i += step) {
      for (const b of coords[i].bubbles) sample.push({ x: padX + b.x * innerW, y: padY + b.y * innerH });
    }
    let bestFit = 0;
    for (const [dx, dy] of [[0, 0], [0, -4], [0, 4], [-4, 0], [4, 0]]) {
      let hit = 0;
      for (let i = 0; i < sample.length; i++) {
        if (measureBubbleRingScore(gray, RW, RH, sample[i].x + dx, sample[i].y + dy, br) > 15) hit++;
      }
      const f = sample.length ? hit / sample.length : 0;
      if (f > bestFit) bestFit = f;
    }
    return bestFit;
  }

  function evaluateHeaderCodeFit(gray, RW, RH, padX, padY, innerW, innerH, tpl) {
    if (!tpl || !tpl.codeCols4 || !tpl.codeCols4.length || !tpl.headerRows || tpl.headerRows.length !== 10) return 0;
    const sr = Math.max(3.5, (tpl.sbdR || 0.0062) * innerW * 0.85);
    let bestFit = 0;
    for (const [dx, dy] of [[0, 0], [0, -4], [0, 4], [-4, 0], [4, 0]]) {
      let hit = 0, total = 0;
      for (let ci = 0; ci < tpl.codeCols4.length; ci++) {
        for (let ri = 0; ri < 10; ri += 2) {
          const cx = padX + tpl.codeCols4[ci] * innerW + dx;
          const cy = padY + tpl.headerRows[ri] * innerH + dy;
          if (measureBubbleRingScore(gray, RW, RH, cx, cy, sr) > 14) hit++;
          total++;
        }
      }
      const f = total ? hit / total : 0;
      if (f > bestFit) bestFit = f;
    }
    return bestFit;
  }

  // AI TEACHER-EYE AUTO DISCOVERY: Tự quét toàn bộ ô tròn in thật trên ảnh phẳng,
  // tự tìm lại X/Y cho Mã đề, SBD, Phần I, Phần II, Phần III khi mẫu bị lệch!
  function autoDiscoverSheetGrid(gray, RW, RH, padX, padY, innerW, innerH) {
    // 1. Nhị phân hóa cục bộ bằng ảnh tích phân trong vùng ROI [padX..padX+innerW, padY..padY+innerH]
    const iw = innerW + 1;
    const ii = new Float64Array(iw * (innerH + 1));
    for (let y = 0; y < innerH; y++) {
      let rs = 0;
      const srcRow = (y + padY) * RW + padX;
      const cR = (y + 1) * iw, pR = y * iw;
      for (let x = 0; x < innerW; x++) {
        rs += gray[srcRow + x];
        ii[cR + x + 1] = ii[pR + x + 1] + rs;
      }
    }

    const rad = 20;
    const bin = new Uint8Array(innerW * innerH);
    for (let y = 0; y < innerH; y++) {
      const y0 = Math.max(0, y - rad), y1 = Math.min(innerH - 1, y + rad);
      const r0 = y0 * iw, r1 = (y1 + 1) * iw, dstRow = y * innerW;
      const srcRow = (y + padY) * RW + padX;
      for (let x = 0; x < innerW; x++) {
        const x0 = Math.max(0, x - rad), x1 = Math.min(innerW - 1, x + rad);
        const area = (x1 - x0 + 1) * (y1 - y0 + 1);
        const mean = (ii[r1 + x1 + 1] - ii[r0 + x1 + 1] - ii[r1 + x0] + ii[r0 + x0]) / area;
        const g = gray[srcRow + x];
        bin[dstRow + x] = (g < mean - 15 && g < 195) ? 1 : 0;
      }
    }

    // 2. Dò các thành phần liên thông có hình tròn (ô trống hoặc ô đã tô)
    const visited = new Uint8Array(innerW * innerH);
    const queue = new Int32Array(innerW * innerH);
    const bubbles = [];
    const minD = Math.max(10, Math.round(innerW * 0.0105));
    const maxD = Math.max(26, Math.round(innerW * 0.030));

    for (let y = 2; y < innerH - 2; y++) {
      for (let x = 2; x < innerW - 2; x++) {
        const p = y * innerW + x;
        if (!bin[p] || visited[p]) continue;
        let qh = 0, qt = 0;
        queue[qt++] = p; visited[p] = 1;
        let minX = x, maxX = x, minY = y, maxY = y, area = 0, sumX = 0, sumY = 0;
        while (qh < qt) {
          const cur = queue[qh++];
          const cy = Math.floor(cur / innerW), cx = cur - cy * innerW;
          area++; sumX += cx; sumY += cy;
          if (cx < minX) minX = cx; if (cx > maxX) maxX = cx;
          if (cy < minY) minY = cy; if (cy > maxY) maxY = cy;
          if (area > maxD * maxD * 1.4) break;
          for (const nb of [cur - 1, cur + 1, cur - innerW, cur + innerW]) {
            if (nb >= 0 && nb < innerW * innerH && bin[nb] && !visited[nb]) {
              visited[nb] = 1; queue[qt++] = nb;
            }
          }
        }
        const bw = maxX - minX + 1, bh = maxY - minY + 1;
        if (bw >= minD && bw <= maxD && bh >= minD && bh <= maxD) {
          const aspect = bw / bh;
          const fill = area / (bw * bh);
          if (aspect >= 0.72 && aspect <= 1.38 && fill >= 0.18 && fill <= 0.88) {
            const cDark = bin[minY * innerW + minX] + bin[minY * innerW + maxX] + bin[maxY * innerW + minX] + bin[maxY * innerW + maxX];
            if (fill > 0.78 && cDark >= 3) continue; // Bỏ ô vuông đen đặc
            bubbles.push({
              u: (sumX / area) / innerW,
              v: (sumY / area) / innerH,
              r: (bw + bh) / (4 * innerW)
            });
          }
        }
      }
    }

    if (bubbles.length < 28) return null;

    // 3. Phân tích vùng đầu phiếu (v < 0.31): tìm cột Mã đề (3 hoặc 4 cột bên phải) & SBD (6-8 cột kế bên nếu có)
    const hdrBubbles = bubbles.filter((b) => b.v >= 0.03 && b.v <= 0.31 && b.u >= 0.55);
    const hdrColsAll = cluster1D(hdrBubbles.map((b) => b.u), 0.011, 4).map((c) => c.val);
    let codeCols4 = null, sbdCols = [], headerRows = null;
    if (hdrColsAll.length >= 3) {
      // Nhóm các cột liên tiếp cách đều nhau (~0.018..0.028)
      const colGroups = [];
      hdrColsAll.forEach((u) => {
        if (!colGroups.length || u - colGroups[colGroups.length - 1][colGroups[colGroups.length - 1].length - 1] > 0.036) {
          colGroups.push([u]);
        } else {
          colGroups[colGroups.length - 1].push(u);
        }
      });
      const rightMost = colGroups[colGroups.length - 1];
      if (rightMost && (rightMost.length === 4 || rightMost.length === 3)) {
        codeCols4 = rightMost.length === 4 ? rightMost : [rightMost[0] - (rightMost[1] - rightMost[0]), ...rightMost];
      }
      if (colGroups.length >= 2) {
        const leftGrp = colGroups[colGroups.length - 2];
        if (leftGrp.length >= 5 && leftGrp.length <= 10) sbdCols = leftGrp;
      }
      const hRowsRaw = cluster1D(hdrBubbles.map((b) => b.v), 0.009, 2).map((r) => r.val);
      if (hRowsRaw.length >= 8) {
        headerRows = linspace(hRowsRaw[0], hRowsRaw[hRowsRaw.length - 1], 10);
      }
    }

    // 4. Phân tích thân phiếu (v >= 0.32): chia dải hàng ngang theo khoảng trống > 0.032
    const bodyBubbles = bubbles.filter((b) => b.v >= 0.32 && b.v <= 0.97);
    const rowClusters = cluster1D(bodyBubbles.map((b) => b.v), 0.0075, 5);
    const bands = [];
    rowClusters.forEach((rc) => {
      if (!bands.length || rc.val - bands[bands.length - 1][bands[bands.length - 1].length - 1].val > 0.032) {
        bands.push([rc]);
      } else {
        bands[bands.length - 1].push(rc);
      }
    });

    // Dải Phần I: dải đầu tiên có >= 5 hàng (thường 10 hàng x 4 khối = 40 câu, hoặc 20 hàng x 2 khối)
    let p1Blocks = [];
    const p1Band = bands.find((b) => b.length >= 5 && b[0].val < 0.62);
    if (p1Band) {
      const v0 = p1Band[0].val, v1 = p1Band[p1Band.length - 1].val;
      const p1Rows = p1Band.map((r) => r.val);
      const bPts = bodyBubbles.filter((b) => b.v >= v0 - 0.012 && b.v <= v1 + 0.012);
      const rawCols = cluster1D(bPts.map((b) => b.u), 0.014, Math.max(3, Math.floor(p1Rows.length * 0.45))).map((c) => c.val);

      // Lọc bỏ cột số thứ tự câu hỏi (cột số đứng sát cột A cách < 0.032) và nhóm thành các cụm đúng 4 cột A-B-C-D
      const groups = [];
      rawCols.forEach((u) => {
        if (!groups.length || u - groups[groups.length - 1][groups[groups.length - 1].length - 1] > 0.068) {
          groups.push([u]);
        } else {
          groups[groups.length - 1].push(u);
        }
      });

      groups.forEach((g) => {
        if (g.length === 4) {
          p1Blocks.push({ cols: g, rows: p1Rows });
        } else if (g.length === 5) {
          // Chọn 4 cột cách đều nhất (loại bỏ cột số thứ tự câu bị dính ở bên trái)
          const dLeft = g[1] - g[0], dMid = g[2] - g[1], dRight = g[4] - g[3];
          if (Math.abs(dRight - dMid) <= Math.abs(dLeft - dMid)) p1Blocks.push({ cols: g.slice(1), rows: p1Rows });
          else p1Blocks.push({ cols: g.slice(0, 4), rows: p1Rows });
        }
      });
    }

    if (!p1Blocks.length) return null;

    const avgR = bubbles.reduce((s, b) => s + b.r, 0) / bubbles.length;
    return {
      p1Blocks,
      sbdCols,
      codeCols4,
      headerRows,
      bubbleR: Math.max(0.0062, Math.min(0.0095, avgR)),
      totalBubblesFound: bubbles.length
    };
  }

  // Tự động vi chỉnh bám tâm từng khối ô tròn (Sub-pixel Micro-Alignment)
  function autoSnapBlockOffset(gray, RW, RH, flatPts, rNorm) {
    if (!flatPts || flatPts.length < 4) return { dx: 0, dy: 0 };
    const step = Math.max(1, Math.floor(flatPts.length / 48));
    const samplePts = [];
    for (let i = 0; i < flatPts.length; i += step) samplePts.push(flatPts[i]);

    const rRing = Math.max(3.5, rNorm * 1.05);
    const rOut = Math.max(5.5, rNorm * 1.58);
    const cos8 = [], sin8 = [];
    for (let k = 0; k < 8; k++) {
      const a = (k * Math.PI) / 4;
      cos8.push(Math.cos(a)); sin8.push(Math.sin(a));
    }

    function evalShift(dx, dy) {
      let scoreSum = 0, valid = 0;
      for (let i = 0; i < samplePts.length; i++) {
        const cx = samplePts[i].x + dx, cy = samplePts[i].y + dy;
        if (cx - rOut < 2 || cx + rOut >= RW - 2 || cy - rOut < 2 || cy + rOut >= RH - 2) continue;
        let ringSum = 0, outSum = 0;
        for (let k = 0; k < 8; k++) {
          const rx = Math.round(cx + cos8[k] * rRing), ry = Math.round(cy + sin8[k] * rRing);
          const ox = Math.round(cx + cos8[k] * rOut), oy = Math.round(cy + sin8[k] * rOut);
          ringSum += gray[ry * RW + rx];
          outSum += gray[oy * RW + ox];
        }
        scoreSum += (outSum - ringSum) / 8;
        valid++;
      }
      if (!valid) return -1e9;
      return (scoreSum / valid) - 0.32 * (dx * dx + dy * dy);
    }

    const baseScore = evalShift(0, 0);
    let bestDx = 0, bestDy = 0, bestScore = baseScore;
    for (let dy = -7; dy <= 7; dy += 2) {
      for (let dx = -7; dx <= 7; dx += 2) {
        const sc = evalShift(dx, dy);
        if (sc > bestScore) { bestScore = sc; bestDx = dx; bestDy = dy; }
      }
    }
    const cDx = bestDx, cDy = bestDy;
    for (let dy = cDy - 1; dy <= cDy + 1; dy++) {
      for (let dx = cDx - 1; dx <= cDx + 1; dx++) {
        if (Math.abs(dx) > 7 || Math.abs(dy) > 7) continue;
        const sc = evalShift(dx, dy);
        if (sc > bestScore) { bestScore = sc; bestDx = dx; bestDy = dy; }
      }
    }
    if (bestScore > baseScore + 1.0) return { dx: bestDx, dy: bestDy };
    return { dx: 0, dy: 0 };
  }

  // Chọn mẫu chuẩn khớp tốt nhất hoặc tự chạy AI Teacher-Eye Auto-Discovery nếu mẫu đang chọn bị lệch!
  function resolveActiveGeometry(warp, template, structure, enableAiTeacherMode) {
    const { gray, RW, RH, padX, padY, innerW, innerH } = warp;
    const baseFit = evaluateTemplateFit(gray, RW, RH, padX, padY, innerW, innerH, template, structure.p1Count || 40);
    if (!enableAiTeacherMode || baseFit >= 0.72) {
      return { effectiveTemplate: template, aiMatchedName: '', aiAutoAdapted: false, fitScore: Math.round(baseFit * 100) };
    }

    // 1. Thử so khớp nhanh với cả 5 mẫu phiếu chuẩn tích hợp sẵn (trong trường hợp giáo viên tải nhầm phiếu mẫu chưa căn hoặc chọn nhầm mẫu!)
    // Đánh giá tất cả 5 mẫu chuẩn; nếu phiếu không có bảng tô tròn SBD và "Mẫu Trung Cấp Công nghệ và Du Lịch" khớp ngang ngửa, ưu tiên đúng mẫu này!
    let bestBuiltin = null, bestBuiltinFit = baseFit;
    const builtinScores = [];
    (window.HKNTemplates.BUILTIN_TEMPLATES || []).forEach((bt) => {
      if (bt.id === template.id) return;
      const fit = evaluateTemplateFit(gray, RW, RH, padX, padY, innerW, innerH, bt, structure.p1Count || 40);
      builtinScores.push({ bt, fit });
      if (fit > bestBuiltinFit + 0.12) {
        bestBuiltinFit = fit;
        bestBuiltin = bt;
      }
    });
    if (bestBuiltin && bestBuiltin.id !== 'tpl_trungcap_catphach') {
      const tcEntry = builtinScores.find((e) => e.bt.id === 'tpl_trungcap_catphach');
      if (tcEntry && tcEntry.fit >= bestBuiltinFit - 0.05 && tcEntry.fit >= 0.62) {
        // Kiểm tra xem bestBuiltin có thực sự có lưới tô tròn SBD trên tờ giấy không
        const srCheck = Math.max(3.5, (bestBuiltin.sbdR || 0.006) * innerW * 0.85);
        let sbdHits = 0, sbdTot = 0;
        (bestBuiltin.sbdCols || []).forEach((u) => {
          for (let r = 0; r < 10; r += 2) {
            const v = (bestBuiltin.headerRows || [])[r];
            if (v !== undefined) {
              if (isTruePrintedCircle(gray, RW, RH, padX + u * innerW, padY + v * innerH, srCheck)) sbdHits++;
              sbdTot++;
            }
          }
        });
        if (!sbdTot || (sbdHits / sbdTot) < 0.45) {
          bestBuiltin = tcEntry.bt;
          bestBuiltinFit = tcEntry.fit;
        }
      }
    }

    if (bestBuiltin && bestBuiltinFit >= 0.62) {
      return {
        effectiveTemplate: bestBuiltin,
        aiMatchedName: bestBuiltin.name,
        aiAutoAdapted: true,
        fitScore: Math.round(bestBuiltinFit * 100)
      };
    }

    // 2. Nếu là phiếu lạ hoàn toàn chưa có trong 5 mẫu chuẩn -> AI Teacher-Eye tự dò mạng lưới ô tròn trực tiếp trên ảnh!
    const disc = autoDiscoverSheetGrid(gray, RW, RH, padX, padY, innerW, innerH);
    if (disc && disc.p1Blocks && disc.p1Blocks.length) {
      let bestCodeCols = disc.codeCols4;
      let bestHdrRows = disc.headerRows;
      if (!bestCodeCols || !bestHdrRows) {
        let bestHdrTpl = template;
        let bestHdrScore = evaluateHeaderCodeFit(gray, RW, RH, padX, padY, innerW, innerH, template);
        (window.HKNTemplates.BUILTIN_TEMPLATES || []).forEach((bt) => {
          const hs = evaluateHeaderCodeFit(gray, RW, RH, padX, padY, innerW, innerH, bt);
          if (hs > bestHdrScore + 0.08) {
            bestHdrScore = hs;
            bestHdrTpl = bt;
          }
        });
        bestCodeCols = bestCodeCols || bestHdrTpl.codeCols4;
        bestHdrRows = bestHdrRows || bestHdrTpl.headerRows;
      }

      const hybrid = Object.assign({}, template, {
        p1Blocks: disc.p1Blocks,
        maxP1: disc.p1Blocks.reduce((s, b) => s + b.rows.length, 0),
        sbdCols: disc.sbdCols,
        hasSbdGrid: disc.sbdCols.length > 0,
        codeCols4: bestCodeCols,
        headerRows: bestHdrRows,
        bubbleR: disc.bubbleR || template.bubbleR
      });
      const discFit = evaluateTemplateFit(gray, RW, RH, padX, padY, innerW, innerH, hybrid, structure.p1Count || 40);
      if (discFit > baseFit + 0.08) {
        return {
          effectiveTemplate: hybrid,
          aiMatchedName: 'AI Tự dò ô tròn',
          aiAutoAdapted: true,
          fitScore: Math.round(discFit * 100)
        };
      }
    }

    return { effectiveTemplate: template, aiMatchedName: '', aiAutoAdapted: false, fitScore: Math.round(baseFit * 100) };
  }

  function analyzeSheet(sourceOrImageData, W, H, corners, template, structure, codeDigits = 4, sensitivity = 0.19, enableAiTeacherMode = true) {
    let srcCanvas = sourceOrImageData;
    if (!srcCanvas || typeof srcCanvas.getContext !== 'function') {
      srcCanvas = document.createElement('canvas');
      srcCanvas.width = W; srcCanvas.height = H;
      srcCanvas.getContext('2d').putImageData(sourceOrImageData, 0, 0);
    }

    // 1. Nắn phẳng phối cảnh toàn bộ phiếu về mặt phẳng chuẩn
    const warp = warpPerspectiveToStandard(srcCanvas, corners, template);
    const { rectCanvas, rectCorners, gray, RW, RH, padX, padY, innerW, innerH, Hinv } = warp;
    const Hmat = computeHomography(corners);
    const toFlat = (u, v) => ({ x: padX + u * innerW, y: padY + v * innerH });
    const flatToOrig = (fx, fy) => projectPoint(Hinv, fx, fy);
    const spanXOrig = Math.hypot(corners[1].x - corners[0].x, corners[1].y - corners[0].y);
    const origScale = spanXOrig / innerW;

    // 2. AI tự kiểm tra độ khớp tọa độ X/Y — tự động điều chỉnh khớp 100% nếu mẫu lệch!
    const geo = resolveActiveGeometry(warp, template, structure, enableAiTeacherMode);
    const effTpl = geo.effectiveTemplate;
    const flatFiducials = detectFlatInternalFiducials(gray, RW, RH);

    function sampleGrayBubble(cx, cy, rIn, rBgIn, rBgOut) {
      const x0 = Math.max(0, Math.floor(cx - rBgOut)), x1 = Math.min(RW - 1, Math.ceil(cx + rBgOut));
      const y0 = Math.max(0, Math.floor(cy - rBgOut)), y1 = Math.min(RH - 1, Math.ceil(cy + rBgOut));
      const rIn2 = rIn * rIn, rBgIn2 = rBgIn * rBgIn, rBgOut2 = rBgOut * rBgOut;
      let inSum = 0, inCnt = 0;
      const bgVals = [];
      for (let y = y0; y <= y1; y++) {
        const dy = y - cy, rowOff = y * RW;
        for (let x = x0; x <= x1; x++) {
          const dx = x - cx, d2 = dx * dx + dy * dy;
          if (d2 <= rIn2) {
            inSum += gray[rowOff + x];
            inCnt++;
          } else if (d2 >= rBgIn2 && d2 <= rBgOut2) {
            bgVals.push(gray[rowOff + x]);
          }
        }
      }
      const vIn = inCnt > 0 ? inSum / inCnt : 255;
      let vBg = 255;
      if (bgVals.length > 0) {
        bgVals.sort((a, b) => a - b);
        vBg = bgVals[Math.min(bgVals.length - 1, Math.floor(bgVals.length * 0.80))];
      }
      return Math.max(0, (vBg - vIn) / Math.max(40, vBg));
    }

    function pickDarkestBubble(group, minFill = sensitivity) {
      if (!group.length) return { value: '', status: 'blank', darkest: 0 };
      const rawVals = group.map((g) => g.fill).sort((a, b) => a - b);
      const baseIdx = group.length <= 2 ? 0 : Math.min(1, rawVals.length - 1);
      const baseline = Math.min(rawVals[baseIdx], 0.12);
      const scored = group.map((g) => ({ label: g.label, sc: Math.max(0, g.fill - baseline), pt: g.pt, flatPt: g.flatPt })).sort((a, b) => b.sc - a.sc);
      const best = scored[0], second = scored[1] || { sc: 0 };

      if (best.sc < minFill) return { value: '', status: 'blank', darkest: best.sc };
      if (second.sc >= minFill) return { value: best.label, status: 'darkest_pref', altLabel: second.label, darkest: best.sc };
      return { value: best.label, status: best.sc < (minFill + 0.07) ? 'low_conf' : 'ok', darkest: best.sc };
    }

    // 3. Kiểm tra vùng SBD có thực sự tồn tại vòng tròn in trên giấy không (tránh đọc nhầm chữ "Thí sinh lưu ý" trên phiếu cắt phách!)
    const srFlat = Math.max(3.5, (effTpl.sbdR || 0.006) * innerW * 0.74);
    const codeSamplePts = [];
    (effTpl.codeCols4 || []).forEach((u) => (effTpl.headerRows || []).forEach((v) => codeSamplePts.push(toFlat(u, v))));
    const codeOff = autoSnapBlockOffset(gray, RW, RH, codeSamplePts, srFlat * 1.25);

    const sbdMarks = [], flatSbdMarks = [], flatSbdGrid = [];
    let sbdRaw = '', sbdFilled = 0;
    const isNoSbdTemplate = effTpl.hasSbdGrid === false || effTpl.id === 'tpl_trungcap_catphach';
    const rawSbdCols = isNoSbdTemplate ? [] : (effTpl.sbdCols || []);

    let sbdGridVerified = false;
    if (rawSbdCols.length >= 4 && (effTpl.headerRows || []).length === 10) {
      const sbdPts = [];
      rawSbdCols.forEach((u) => effTpl.headerRows.forEach((v) => sbdPts.push(toFlat(u, v))));
      const sbdOff = autoSnapBlockOffset(gray, RW, RH, sbdPts, srFlat * 1.25);
      // Xác minh nghiêm ngặt đối xứng vòng tròn thật trong vùng SBD (>= 58% ô là vòng tròn thực -> loại 100% văn bản "Thí sinh lưu ý"!)
      let circleHits = 0, checks = 0;
      for (let i = 0; i < sbdPts.length; i += 2) {
        if (isTruePrintedCircle(gray, RW, RH, sbdPts[i].x + sbdOff.dx, sbdPts[i].y + sbdOff.dy, srFlat * 1.2)) circleHits++;
        checks++;
      }
      sbdGridVerified = checks > 0 && (circleHits / checks) >= 0.58;

      if (sbdGridVerified) {
        rawSbdCols.forEach((u) => {
          const grp = effTpl.headerRows.map((v, d) => {
            const fp0 = toFlat(u, v);
            const fp = { x: fp0.x + sbdOff.dx, y: fp0.y + sbdOff.dy };
            const op = flatToOrig(fp.x, fp.y);
            flatSbdGrid.push({ x: fp.x, y: fp.y, r: srFlat * 1.55 });
            return { label: String(d), fill: sampleGrayBubble(fp.x, fp.y, srFlat, srFlat * 1.4, srFlat * 2.1), pt: op, flatPt: fp };
          });
          const r = pickDarkestBubble(grp, sensitivity);
          if (r.value !== '') {
            sbdRaw += r.value; sbdFilled++;
            const hit = grp.find((g) => g.label === r.value);
            if (hit) {
              sbdMarks.push({ x: hit.pt.x, y: hit.pt.y, r: srFlat * origScale * 1.55 });
              flatSbdMarks.push({ x: hit.flatPt.x, y: hit.flatPt.y, r: srFlat * 1.55 });
            }
          }
        });
      }
    }

    // 4. Đọc Mã đề thi
    const allCodeCols = effTpl.codeCols4 || [];
    const activeCodeCols = codeDigits === 3 ? allCodeCols.slice(-3) : allCodeCols;
    const codeMarks = [], flatCodeMarks = [], flatCodeGrid = [];
    let codeRaw = '', codeFilled = 0;
    activeCodeCols.forEach((u) => {
      const grp = (effTpl.headerRows || []).map((v, d) => {
        const fp0 = toFlat(u, v);
        const fp = { x: fp0.x + codeOff.dx, y: fp0.y + codeOff.dy };
        const op = flatToOrig(fp.x, fp.y);
        flatCodeGrid.push({ x: fp.x, y: fp.y, r: srFlat * 1.55 });
        return { label: String(d), fill: sampleGrayBubble(fp.x, fp.y, srFlat, srFlat * 1.4, srFlat * 2.1), pt: op, flatPt: fp };
      });
      const r = pickDarkestBubble(grp, sensitivity);
      if (r.value !== '') {
        codeRaw += r.value; codeFilled++;
        const hit = grp.find((g) => g.label === r.value);
        if (hit) {
          codeMarks.push({ x: hit.pt.x, y: hit.pt.y, r: srFlat * origScale * 1.55 });
          flatCodeMarks.push({ x: hit.flatPt.x, y: hit.flatPt.y, r: srFlat * 1.55 });
        }
      }
    });

    // 5. Vi chỉnh & chấm Phần I (tự bám tâm từng khối A-B-C-D)
    const brFlat = Math.max(4.5, (effTpl.bubbleR || 0.0074) * innerW * 0.74);
    const p1Ans = [], p1Status = [], p1Positions = [], flatP1Positions = [];
    const p1Limit = Math.min(structure.p1Count || 0, effTpl.maxP1 || 0);
    let qNum = 1;

    for (const blk of (effTpl.p1Blocks || [])) {
      if (qNum > p1Limit) break;
      const blkSample = [];
      for (const y of blk.rows) for (const x of blk.cols) blkSample.push(toFlat(x, y));
      const bOff = autoSnapBlockOffset(gray, RW, RH, blkSample, brFlat * 1.3);

      for (const y of blk.rows) {
        if (qNum > p1Limit) break;
        const grp = [], bPts = [], fbPts = [];
        ['A', 'B', 'C', 'D'].forEach((opt, idx) => {
          const fp0 = toFlat(blk.cols[idx], y);
          const fp = { x: fp0.x + bOff.dx, y: fp0.y + bOff.dy };
          const op = flatToOrig(fp.x, fp.y);
          grp.push({ label: opt, fill: sampleGrayBubble(fp.x, fp.y, brFlat, brFlat * 1.45, brFlat * 2.15), pt: op, flatPt: fp });
          bPts.push({ opt, x: op.x, y: op.y, r: brFlat * origScale * 1.55 });
          fbPts.push({ opt, x: fp.x, y: fp.y, r: brFlat * 1.55 });
        });
        const r = pickDarkestBubble(grp, sensitivity);
        p1Ans.push(r.value); p1Status.push(r.status);
        p1Positions.push({ num: qNum, bubbles: bPts, _grp: grp });
        flatP1Positions.push({ num: qNum, bubbles: fbPts });
        qNum++;
      }
    }

    // PHỤC HỒI ĐỘ TƯƠNG PHẢN TỰ ĐỘNG (chống lỗi 0 điểm trên iOS/Android hoặc khi kéo nhầm ngưỡng quá cao!)
    const p1FilledCount = p1Ans.filter(Boolean).length;
    if (p1Limit >= 6 && p1FilledCount <= 2) {
      const relaxedMin = Math.min(0.14, Math.max(0.10, sensitivity - 0.07));
      let recoveredCnt = 0;
      const recAns = [], recSt = [];
      for (let i = 0; i < p1Positions.length; i++) {
        const grp = p1Positions[i]._grp || [];
        const r2 = pickDarkestBubble(grp, relaxedMin);
        recAns.push(r2.value); recSt.push(r2.status);
        if (r2.value) recoveredCnt++;
      }
      if (recoveredCnt > p1FilledCount + 2) {
        for (let i = 0; i < recAns.length; i++) { p1Ans[i] = recAns[i]; p1Status[i] = recSt[i]; }
      }
    }
    p1Positions.forEach((p) => { delete p._grp; });

    // 6. Vi chỉnh & chấm Phần II (Đúng / Sai)
    const p2Count = Math.min(structure.p2Count || 0, (effTpl.p2Questions || []).length);
    const p2Ans = [], p2Status = [], p2Positions = [], flatP2Positions = [];
    if (p2Count > 0) {
      const p2Sample = [];
      for (let qIdx = 0; qIdx < p2Count; qIdx++) {
        const qDef = effTpl.p2Questions[qIdx];
        for (let s = 0; s < 4; s++) {
          p2Sample.push(toFlat(qDef.cols[0], qDef.rows[s]));
          p2Sample.push(toFlat(qDef.cols[1], qDef.rows[s]));
        }
      }
      const p2Off = autoSnapBlockOffset(gray, RW, RH, p2Sample, brFlat * 1.3);

      for (let qIdx = 0; qIdx < p2Count; qIdx++) {
        const qDef = effTpl.p2Questions[qIdx];
        const qVals = [], qSts = [], qSubPts = [], fqSubPts = [];
        for (let sub = 0; sub < 4; sub++) {
          const y = qDef.rows[sub];
          const fpD0 = toFlat(qDef.cols[0], y), fpS0 = toFlat(qDef.cols[1], y);
          const fpD = { x: fpD0.x + p2Off.dx, y: fpD0.y + p2Off.dy };
          const fpS = { x: fpS0.x + p2Off.dx, y: fpS0.y + p2Off.dy };
          const ptD = flatToOrig(fpD.x, fpD.y), ptS = flatToOrig(fpS.x, fpS.y);
          const grp = [
            { label: 'Đ', fill: sampleGrayBubble(fpD.x, fpD.y, brFlat, brFlat * 1.45, brFlat * 2.15), pt: ptD, flatPt: fpD },
            { label: 'S', fill: sampleGrayBubble(fpS.x, fpS.y, brFlat, brFlat * 1.45, brFlat * 2.15), pt: ptS, flatPt: fpS }
          ];
          const r = pickDarkestBubble(grp, sensitivity);
          qVals.push(r.value); qSts.push(r.status);
          qSubPts.push({ sub, bubbles: [{ opt: 'Đ', x: ptD.x, y: ptD.y, r: brFlat * origScale * 1.5 }, { opt: 'S', x: ptS.x, y: ptS.y, r: brFlat * origScale * 1.5 }] });
          fqSubPts.push({ sub, bubbles: [{ opt: 'Đ', x: fpD.x, y: fpD.y, r: brFlat * 1.5 }, { opt: 'S', x: fpS.x, y: fpS.y, r: brFlat * 1.5 }] });
        }
        p2Ans.push(qVals); p2Status.push(qSts);
        p2Positions.push({ num: qIdx + 1, subs: qSubPts });
        flatP2Positions.push({ num: qIdx + 1, subs: fqSubPts });
      }
    }

    // 7. Vi chỉnh & chấm Phần III (Điền số)
    const p3Count = Math.min(structure.p3Count || 0, (effTpl.p3Questions || []).length);
    const p3Ans = [], p3Positions = [], flatP3Positions = [], flatP3Grid = [];
    const r3Flat = Math.max(3.8, brFlat * 0.9);
    if (p3Count > 0) {
      const p3Sample = [];
      for (let qIdx = 0; qIdx < p3Count; qIdx++) {
        const qDef = effTpl.p3Questions[qIdx];
        for (let c = 0; c < 4; c++) {
          for (let r = 2; r < 12; r += 2) p3Sample.push(toFlat(qDef.cols[c], qDef.rows[r]));
        }
      }
      const p3Off = autoSnapBlockOffset(gray, RW, RH, p3Sample, r3Flat * 1.25);

      for (let qIdx = 0; qIdx < p3Count; qIdx++) {
        const qDef = effTpl.p3Questions[qIdx];
        let valStr = '';
        const colMarks = [], fColMarks = [];
        for (let c = 0; c < 4; c++) {
          const u = qDef.cols[c], grp = [];
          for (let r = 0; r < 12; r++) {
            if (r === 0 && c !== 0) continue;
            if (r === 1 && (c === 0 || c === 3)) continue;
            const fp0 = toFlat(u, qDef.rows[r]);
            const fp = { x: fp0.x + p3Off.dx, y: fp0.y + p3Off.dy };
            const op = flatToOrig(fp.x, fp.y);
            flatP3Grid.push({ x: fp.x, y: fp.y, r: r3Flat * 1.45 });
            grp.push({ label: P3_SYMBOLS[r], fill: sampleGrayBubble(fp.x, fp.y, r3Flat, r3Flat * 1.4, r3Flat * 2.05), pt: op, flatPt: fp });
          }
          const res = pickDarkestBubble(grp, sensitivity);
          if (res.value !== '') {
            valStr += res.value;
            const hit = grp.find((g) => g.label === res.value);
            if (hit) {
              colMarks.push({ col: c, val: res.value, x: hit.pt.x, y: hit.pt.y, r: r3Flat * origScale * 1.5 });
              fColMarks.push({ col: c, val: res.value, x: hit.flatPt.x, y: hit.flatPt.y, r: r3Flat * 1.5 });
            }
          }
        }
        p3Ans.push(valStr);
        p3Positions.push({ num: qIdx + 1, marks: colMarks, qDef });
        flatP3Positions.push({ num: qIdx + 1, marks: fColMarks, qDef });
      }
    }

    return {
      detectedSbd: sbdGridVerified && sbdFilled >= 3 ? sbdRaw : '',
      sbdComplete: sbdGridVerified && sbdFilled === rawSbdCols.length,
      sbdGridVerified,
      detectedExamCode: codeFilled === activeCodeCols.length ? codeRaw : (codeFilled >= 2 ? codeRaw : ''),
      codeComplete: codeFilled === activeCodeCols.length,
      sbdMarks, codeMarks,
      p1: p1Ans, p1Status, p1Positions,
      p2: p2Ans, p2Status, p2Positions,
      p3: p3Ans, p3Positions,
      Hmat,
      rectCanvas, rectCorners,
      flatSbdMarks, flatCodeMarks, flatSbdGrid, flatCodeGrid, flatP3Grid,
      flatP1Positions, flatP2Positions, flatP3Positions,
      flatFiducials,
      tiltDeg: estimateTiltDeg(corners),
      aiAutoAdapted: geo.aiAutoAdapted,
      aiMatchedName: geo.aiMatchedName,
      fitScore: geo.fitScore
    };
  }

  // Vẽ kết quả trực quan HKN-ScanTN (khung ô vuông định vị, chấm xanh mốc đen & vòng tròn Đúng/Sai/Đáp án)
  function drawOverlay(ctx, sourceCanvas, corners, analysis, studentAns, examKey, gradeObj, showHandles = true, viewMode = 'orig', advStyle = false) {
    if (!ctx || !ctx.canvas) return;
    const useFlat = (viewMode === 'flat' || advStyle) && analysis && analysis.rectCanvas && analysis.rectCanvas.width > 0;
    const baseCanvas = useFlat ? analysis.rectCanvas : sourceCanvas;
    if (!baseCanvas || !baseCanvas.width || !baseCanvas.height) return;
    if (ctx.canvas.width !== baseCanvas.width || ctx.canvas.height !== baseCanvas.height) {
      ctx.canvas.width = baseCanvas.width;
      ctx.canvas.height = baseCanvas.height;
    }
    const W = ctx.canvas.width, H = ctx.canvas.height;
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, W, H);
    ctx.drawImage(baseCanvas, 0, 0);
    ctx.save();

    // Vẽ chấm xanh mốc đen + lưới ô định vị trên ảnh phẳng (chế độ Xem nâng cao nét xanh dương nhạt rõ ràng)
    if (useFlat && analysis) {
      (analysis.flatFiducials || []).forEach((f) => {
        ctx.beginPath();
        ctx.arc(f.x, f.y, 4.2, 0, Math.PI * 2);
        ctx.fillStyle = '#16a34a';
        ctx.fill();
        ctx.strokeStyle = '#ffffff';
        ctx.lineWidth = 1.5;
        ctx.stroke();
      });

      const drawCellBox = (x, y, r) => {
        const s = Math.max(9, r * 1.12);
        ctx.strokeStyle = advStyle ? 'rgba(26, 115, 232, 0.58)' : 'rgba(26, 115, 232, 0.28)';
        ctx.lineWidth = advStyle ? 1.5 : 0.9;
        ctx.strokeRect(x - s, y - s, s * 2, s * 2);
      };
      const drawWhiteCell = drawCellBox;
      (analysis.flatCodeGrid || []).forEach((g) => drawWhiteCell(g.x, g.y, g.r));
      (analysis.flatSbdGrid || []).forEach((g) => drawWhiteCell(g.x, g.y, g.r));
      (analysis.flatP1Positions || []).forEach((pos) => pos.bubbles.forEach((b) => drawWhiteCell(b.x, b.y, b.r)));
      (analysis.flatP2Positions || []).forEach((qPos) => qPos.subs.forEach((sub) => sub.bubbles.forEach((b) => drawWhiteCell(b.x, b.y, b.r))));
      (analysis.flatP3Grid || []).forEach((g) => drawWhiteCell(g.x, g.y, g.r));
    }

    const activeCorners = useFlat ? analysis.rectCorners : corners;
    if (showHandles && !advStyle && activeCorners) {
      ctx.strokeStyle = useFlat ? 'rgba(29, 185, 100, 0.80)' : 'rgba(26, 115, 232, 0.88)';
      ctx.lineWidth = Math.max(2, W * 0.0022);
      ctx.setLineDash([10, 6]);
      ctx.beginPath();
      ctx.moveTo(activeCorners[0].x, activeCorners[0].y);
      for (let i = 1; i < 4; i++) ctx.lineTo(activeCorners[i].x, activeCorners[i].y);
      ctx.closePath();
      ctx.stroke();
      ctx.setLineDash([]);
    }

    if (analysis) {
      const sbdList = useFlat ? analysis.flatSbdMarks : analysis.sbdMarks;
      const codeList = useFlat ? analysis.flatCodeMarks : analysis.codeMarks;
      const p1List = useFlat ? analysis.flatP1Positions : analysis.p1Positions;
      const p2List = useFlat ? analysis.flatP2Positions : analysis.p2Positions;
      const p3List = useFlat ? analysis.flatP3Positions : analysis.p3Positions;

      (sbdList || []).forEach((m) => {
        ctx.beginPath(); ctx.arc(m.x, m.y, m.r, 0, Math.PI * 2);
        ctx.fillStyle = 'rgba(34, 197, 94, 0.30)'; ctx.fill();
        ctx.strokeStyle = '#16a34a'; ctx.lineWidth = 2.8; ctx.stroke();
      });
      (codeList || []).forEach((m) => {
        ctx.beginPath(); ctx.arc(m.x, m.y, m.r, 0, Math.PI * 2);
        ctx.fillStyle = 'rgba(34, 197, 94, 0.34)'; ctx.fill();
        ctx.strokeStyle = '#16a34a'; ctx.lineWidth = 3.0; ctx.stroke();
      });

      if (examKey) {
        (p1List || []).forEach((pos, idx) => {
          const chosen = (studentAns.p1 && studentAns.p1[idx]) || '';
          const correct = (examKey.p1 && examKey.p1[idx]) || '';
          const st = (analysis.p1Status && analysis.p1Status[idx]) || 'ok';
          const isRight = chosen && chosen === correct;
          pos.bubbles.forEach((b) => {
            if (b.opt === chosen && isRight) {
              ctx.beginPath(); ctx.arc(b.x, b.y, b.r, 0, Math.PI * 2);
              ctx.fillStyle = 'rgba(29, 185, 100, 0.36)'; ctx.fill();
              ctx.lineWidth = 3.2; ctx.strokeStyle = st === 'darkest_pref' ? '#7c3aed' : '#16a34a'; ctx.stroke();
            } else if (b.opt === chosen && !isRight) {
              ctx.beginPath(); ctx.arc(b.x, b.y, b.r, 0, Math.PI * 2);
              ctx.fillStyle = 'rgba(220, 38, 38, 0.25)'; ctx.fill();
              ctx.lineWidth = 3.2; ctx.strokeStyle = '#dc2626'; ctx.stroke();
            } else if (b.opt === correct && !isRight) {
              ctx.beginPath(); ctx.arc(b.x, b.y, b.r, 0, Math.PI * 2);
              ctx.lineWidth = 3.0; ctx.strokeStyle = '#f59e0b'; ctx.stroke();
            }
          });
        });

        (p2List || []).forEach((qPos, qIdx) => {
          const stuQ = (studentAns.p2 && studentAns.p2[qIdx]) || [];
          const keyQ = (examKey.p2 && examKey.p2[qIdx]) || [];
          qPos.subs.forEach((subObj, sIdx) => {
            const chosen = stuQ[sIdx] || '', correct = keyQ[sIdx] || '';
            const isRight = chosen && chosen === correct;
            subObj.bubbles.forEach((b) => {
              if (b.opt === chosen && isRight) {
                ctx.beginPath(); ctx.arc(b.x, b.y, b.r, 0, Math.PI * 2);
                ctx.fillStyle = 'rgba(29, 185, 100, 0.36)'; ctx.fill();
                ctx.lineWidth = 2.8; ctx.strokeStyle = '#16a34a'; ctx.stroke();
              } else if (b.opt === chosen && !isRight) {
                ctx.beginPath(); ctx.arc(b.x, b.y, b.r, 0, Math.PI * 2);
                ctx.fillStyle = 'rgba(220, 38, 38, 0.28)'; ctx.fill();
                ctx.lineWidth = 2.8; ctx.strokeStyle = '#dc2626'; ctx.stroke();
              } else if (b.opt === correct && !isRight) {
                ctx.beginPath(); ctx.arc(b.x, b.y, b.r, 0, Math.PI * 2);
                ctx.lineWidth = 2.6; ctx.strokeStyle = '#f59e0b'; ctx.stroke();
              }
            });
          });
        });

        (p3List || []).forEach((qPos, qIdx) => {
          const stuVal = String((studentAns.p3 && studentAns.p3[qIdx]) || '').replace(/\./g, ',');
          const keyVal = String((examKey.p3 && examKey.p3[qIdx]) || '').replace(/\./g, ',');
          const ok = stuVal && keyVal && stuVal === keyVal;
          qPos.marks.forEach((m) => {
            ctx.beginPath(); ctx.arc(m.x, m.y, m.r, 0, Math.PI * 2);
            ctx.fillStyle = ok ? 'rgba(29, 185, 100, 0.36)' : 'rgba(220, 38, 38, 0.30)'; ctx.fill();
            ctx.lineWidth = 2.8; ctx.strokeStyle = ok ? '#16a34a' : '#dc2626'; ctx.stroke();
          });
        });
      }
    }

    // Trong chế độ TNMaker Result Popup (advStyle=true), thẻ điểm nằm ở trên cùng nên KHÔNG vẽ hộp điểm đè che lên mặt phiếu!
    if (gradeObj && !advStyle) {
      const bw = Math.round(W * 0.25), bh = Math.round(bw * 0.45);
      const bx = Math.round(W * 0.045), by = Math.round(H * 0.04);
      ctx.fillStyle = 'rgba(21, 88, 176, 0.93)';
      ctx.fillRect(bx, by, bw, bh);
      ctx.strokeStyle = '#ffffff'; ctx.lineWidth = 2.5; ctx.strokeRect(bx, by, bw, bh);
      ctx.fillStyle = '#ffffff'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.font = `bold ${Math.round(bh * 0.45)}px "Segoe UI", Arial, sans-serif`;
      ctx.fillText(`${gradeObj.totalScore.toFixed(2)} đ`, bx + bw / 2, by + bh * 0.40);
      ctx.font = `600 ${Math.round(bh * 0.20)}px "Segoe UI", Arial, sans-serif`;
      ctx.fillText(`Đề ${examKey ? examKey.code : '--'} · P1:${gradeObj.p1Score} P2:${gradeObj.p2Score} P3:${gradeObj.p3Score}`, bx + bw / 2, by + bh * 0.78);
    }

    if (showHandles && !useFlat && corners) {
      const handleR = Math.max(13, W * 0.017);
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

  // Dò 4 góc chuẩn TNmaker nâng cao + CỔNG KIỂM ĐỊNH CHẤT LƯỢNG 5 LỚP (v3.3.14):
  // Lớp 1: Lọc nền màu (chống bắt nhầm họa tiết vải/ga giường/bàn)
  // Lớp 2: Chống mờ (đo phương sai Laplacian độ nét thực trong khung phiếu)
  // Lớp 3: Đầy đủ không mất mép & đủ gần (diện tích tứ giác >= 22% khung ROI, biên an toàn đủ giữ phần đầu phiếu)
  // Lớp 4: Không nghiêng trái/phải/trước/sau (|tiltDeg| <= 7.5°, 4 góc trong 78°..102°, đối xứng cạnh <= 1.18)
  function extractCameraSquaresFast(gray, chroma, ii, sw, sh, offsetDiff, maxDarkGray) {
    const iw = sw + 1;
    const rad = Math.max(10, Math.round(sw * 0.055));
    const bin = new Uint8Array(sw * sh);
    for (let y = 0; y < sh; y++) {
      const y0 = Math.max(0, y - rad), y1 = Math.min(sh - 1, y + rad);
      const r0 = y0 * iw, r1 = (y1 + 1) * iw, rowOff = y * sw;
      for (let x = 0; x < sw; x++) {
        const x0 = Math.max(0, x - rad), x1 = Math.min(sw - 1, x + rad);
        const area = (x1 - x0 + 1) * (y1 - y0 + 1);
        const mean = (ii[r1 + x1 + 1] - ii[r0 + x1 + 1] - ii[r1 + x0] + ii[r0 + x0]) / area;
        const p = rowOff + x;
        const g = gray[p];
        // Mốc góc in đen phải có sắc độ trung tính (chroma < 46) — loại bỏ họa tiết màu xanh/đỏ/tím trên vải nền!
        bin[p] = (g < mean - offsetDiff && g < maxDarkGray && chroma[p] < 46) ? 1 : 0;
      }
    }

    const visited = new Uint8Array(sw * sh);
    const candidates = [];
    const minSide = Math.max(4, Math.round(sw * 0.0095));
    const maxSide = Math.max(30, Math.round(sw * 0.10));
    const queue = new Int32Array(sw * sh);

    for (let y = 0; y < sh; y++) {
      for (let x = 0; x < sw; x++) {
        const p = y * sw + x;
        if (!bin[p] || visited[p]) continue;
        let qh = 0, qt = 0;
        queue[qt++] = p; visited[p] = 1;
        let minX = x, maxX = x, minY = y, maxY = y, area = 0, sumX = 0, sumY = 0, sumGray = 0;
        while (qh < qt) {
          const cur = queue[qh++];
          const cy = Math.floor(cur / sw), cx = cur - cy * sw;
          area++; sumX += cx; sumY += cy; sumGray += gray[cur];
          if (cx < minX) minX = cx; if (cx > maxX) maxX = cx;
          if (cy < minY) minY = cy; if (cy > maxY) maxY = cy;
          if (area > maxSide * maxSide * 2.2) break;
          if (cx > 0 && bin[cur - 1] && !visited[cur - 1]) { visited[cur - 1] = 1; queue[qt++] = cur - 1; }
          if (cx + 1 < sw && bin[cur + 1] && !visited[cur + 1]) { visited[cur + 1] = 1; queue[qt++] = cur + 1; }
          if (cy > 0 && bin[cur - sw] && !visited[cur - sw]) { visited[cur - sw] = 1; queue[qt++] = cur - sw; }
          if (cy + 1 < sh && bin[cur + sw] && !visited[cur + sw]) { visited[cur + sw] = 1; queue[qt++] = cur + sw; }
        }
        const bw = maxX - minX + 1, bh = maxY - minY + 1;
        if (bw >= minSide && bw <= maxSide && bh >= minSide && bh <= maxSide) {
          const aspect = bw / bh;
          const fill = area / (bw * bh);
          const meanIn = sumGray / area;
          if (aspect >= 0.56 && aspect <= 1.78 && fill >= 0.48 && meanIn <= 132) {
            const cx = sumX / area, cy = sumY / area;
            const pad = Math.max(3, Math.round(Math.max(bw, bh) * 0.50));
            let neutralPaperVotes = 0, ringChecks = 0;
            const probes = [
              [cx, minY - pad], [cx, maxY + pad], [minX - pad, cy], [maxX + pad, cy],
              [minX - pad * 0.7, minY - pad * 0.7], [maxX + pad * 0.7, minY - pad * 0.7],
              [maxX + pad * 0.7, maxY + pad * 0.7], [minX - pad * 0.7, maxY + pad * 0.7]
            ];
            for (const [rx, ry] of probes) {
              const ix = Math.round(rx), iy = Math.round(ry);
              if (ix >= 0 && ix < sw && iy >= 0 && iy < sh) {
                ringChecks++;
                const rp = iy * sw + ix;
                // Viền quanh ô vuông đen BẮT BUỘC là nền giấy sáng trung tính (chroma < 38) -> chặn 100% mắt/nét vẽ trên vải màu!
                if (gray[rp] > Math.max(115, meanIn + 30) && chroma[rp] < 38) neutralPaperVotes++;
              }
            }
            if (ringChecks >= 3 && neutralPaperVotes >= Math.max(2, Math.ceil(ringChecks * 0.55))) {
              candidates.push({ roiX: cx / sw, roiY: cy / sh, area, fill, meanIn });
            }
          }
        }
      }
    }
    return candidates;
  }

  function computeQuadLaplacianSharpness(gray, sw, sh, qPx) {
    const minX = Math.max(2, Math.floor(Math.min(qPx[0].x, qPx[3].x) + 6));
    const maxX = Math.min(sw - 3, Math.ceil(Math.max(qPx[1].x, qPx[2].x) - 6));
    const minY = Math.max(2, Math.floor(Math.min(qPx[0].y, qPx[1].y) + 6));
    const maxY = Math.min(sh - 3, Math.ceil(Math.max(qPx[2].y, qPx[3].y) - 6));
    if (maxX - minX < 24 || maxY - minY < 24) return 0;

    let sum = 0, sumSq = 0, cnt = 0;
    for (let y = minY; y <= maxY; y += 2) {
      const row = y * sw;
      for (let x = minX; x <= maxX; x += 2) {
        const p = row + x;
        const lap = (gray[p - 1] + gray[p + 1] + gray[p - sw] + gray[p + sw]) - 4 * gray[p];
        sum += lap;
        sumSq += lap * lap;
        cnt++;
      }
    }
    if (cnt < 30) return 0;
    const mean = sum / cnt;
    return Math.max(0, (sumSq / cnt) - mean * mean);
  }

  function detectTnCameraTargetZones(videoEl, boxesRel, scratchCanvas, roiRel) {
    if (!videoEl || !videoEl.videoWidth || !videoEl.videoHeight) return null;
    const vidW = videoEl.videoWidth, vidH = videoEl.videoHeight;

    const targets = boxesRel || [
      { x0: 0.0, y0: 0.0, x1: 0.28, y1: 0.24 },
      { x0: 0.72, y0: 0.0, x1: 1.0, y1: 0.24 },
      { x0: 0.72, y0: 0.72, x1: 1.0, y1: 1.0 },
      { x0: 0.0, y0: 0.72, x1: 0.28, y1: 1.0 }
    ];

    const rx0 = roiRel ? Math.max(0, roiRel.x0) : Math.max(0, Math.min(...targets.map((b) => b.x0)) - 0.04);
    const ry0 = roiRel ? Math.max(0, roiRel.y0) : Math.max(0, Math.min(...targets.map((b) => b.y0)) - 0.04);
    const rx1 = roiRel ? Math.min(1, roiRel.x1) : Math.min(1, Math.max(...targets.map((b) => b.x1)) + 0.04);
    const ry1 = roiRel ? Math.min(1, roiRel.y1) : Math.min(1, Math.max(...targets.map((b) => b.y1)) + 0.04);

    const sx = Math.floor(rx0 * vidW), sy = Math.floor(ry0 * vidH);
    const sW = Math.max(64, Math.ceil((rx1 - rx0) * vidW));
    const sH = Math.max(64, Math.ceil((ry1 - ry0) * vidH));

    const sc = Math.min(1, 560 / Math.max(sW, sH));
    const sw = Math.max(120, Math.round(sW * sc));
    const sh = Math.max(120, Math.round(sH * sc));

    const c = scratchCanvas || document.createElement('canvas');
    c.width = sw; c.height = sh;
    const ctx = c.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(videoEl, sx, sy, sW, sH, 0, 0, sw, sh);
    const data = ctx.getImageData(0, 0, sw, sh).data;

    const gray = new Float32Array(sw * sh);
    const chroma = new Uint8Array(sw * sh);
    for (let i = 0, p = 0; p < sw * sh; p++, i += 4) {
      const r = data[i], g = data[i + 1], b = data[i + 2];
      gray[p] = 0.299 * r + 0.587 * g + 0.114 * b;
      const mx = r > g ? (r > b ? r : b) : (g > b ? g : b);
      const mn = r < g ? (r < b ? r : b) : (g < b ? g : b);
      chroma[p] = mx - mn;
    }
    const iw = sw + 1;
    const ii = new Float64Array(iw * (sh + 1));
    for (let y = 0; y < sh; y++) {
      let rs = 0;
      const gOff = y * sw, cR = (y + 1) * iw, pR = y * iw;
      for (let x = 0; x < sw; x++) { rs += gray[gOff + x]; ii[cR + x + 1] = ii[pR + x + 1] + rs; }
    }

    // Luôn gộp Pass 1 + Pass 2 trên khung Camera để bắt đủ 4 góc thực ngay cả khi 1 góc hơi sáng
    const raw1 = extractCameraSquaresFast(gray, chroma, ii, sw, sh, 22, 146);
    const raw2 = extractCameraSquaresFast(gray, chroma, ii, sw, sh, 14, 170);
    const rawCands = [...raw1];
    for (const r2 of raw2) {
      if (!rawCands.some((r1) => Math.hypot((r1.roiX - r2.roiX) * sw, (r1.roiY - r2.roiY) * sh) <= 10)) {
        rawCands.push(r2);
      }
    }

    const cands = rawCands.map((pt) => ({
      relX: rx0 + pt.roiX * (rx1 - rx0),
      relY: ry0 + pt.roiY * (ry1 - ry0),
      pxX: pt.roiX * sw,
      pxY: pt.roiY * sh,
      area: pt.area,
      fill: pt.fill,
      meanIn: pt.meanIn
    }));

    const marginX = 0.025 * Math.max(0.35, rx1 - rx0);
    const marginY = 0.025 * Math.max(0.35, ry1 - ry0);
    const pools = [[], [], [], []];

    for (let qi = 0; qi < 4; qi++) {
      const box = targets[qi];
      const bx0 = Math.max(0, box.x0 - marginX), bx1 = Math.min(1, box.x1 + marginX);
      const by0 = Math.max(0, box.y0 - marginY), by1 = Math.min(1, box.y1 + marginY);
      const inBox = cands.filter((pt) => pt.relX >= bx0 && pt.relX <= bx1 && pt.relY >= by0 && pt.relY <= by1);
      inBox.sort((a, b) => (b.area * b.fill * b.fill) - (a.area * a.fill * a.fill));
      pools[qi] = inBox.slice(0, 4);
    }

    const foundRel = pools.map((p) => (p.length ? { x: p[0].relX, y: p[0].relY } : null));
    const hits = pools.filter((p) => p.length > 0).length;
    const roiPxArea = sw * sh;

    let validQuad = false;
    let qualityPassed = false;
    let paperVerified = false;
    let failReason = '';
    let failMessage = '';
    let sharpness = 0;
    let tiltDeg = 0;
    let finalRel = foundRel;
    let finalPx = pools.map((p) => (p.length ? { x: p[0].pxX, y: p[0].pxY } : null));

    if (hits === 4) {
      let bestScore = -1e9, bestCombo = null, bestMeta = null;
      for (const c0 of pools[0]) {
        for (const c1 of pools[1]) {
          for (const c2 of pools[2]) {
            for (const c3 of pools[3]) {
              const qPx = [{ x: c0.pxX, y: c0.pxY }, { x: c1.pxX, y: c1.pxY }, { x: c2.pxX, y: c2.pxY }, { x: c3.pxX, y: c3.pxY }];
              if (!isConvexQuad(qPx)) continue;
              const areaQ = quadArea(qPx);
              if (areaQ < roiPxArea * 0.14) continue;
              const angs = [
                interiorAngleDeg(qPx[3], qPx[0], qPx[1]),
                interiorAngleDeg(qPx[0], qPx[1], qPx[2]),
                interiorAngleDeg(qPx[1], qPx[2], qPx[3]),
                interiorAngleDeg(qPx[2], qPx[3], qPx[0])
              ];
              if (angs.some((a) => a < 58 || a > 122)) continue;

              const wt = Math.hypot(qPx[1].x - qPx[0].x, qPx[1].y - qPx[0].y);
              const wb = Math.hypot(qPx[2].x - qPx[3].x, qPx[2].y - qPx[3].y);
              const hl = Math.hypot(qPx[3].x - qPx[0].x, qPx[3].y - qPx[0].y);
              const hr = Math.hypot(qPx[2].x - qPx[1].x, qPx[2].y - qPx[1].y);
              const wSym = Math.max(wt, wb) / Math.max(1, Math.min(wt, wb));
              const hSym = Math.max(hl, hr) / Math.max(1, Math.min(hl, hr));
              if (wSym > 1.45 || hSym > 1.45) continue;

              const avgW = (wt + wb) / 2, avgH = (hl + hr) / 2;
              const sheetAspect = avgW / Math.max(1, avgH);
              if (sheetAspect < 0.45 || sheetAspect > 1.02) continue;

              const areas = [c0.area, c1.area, c2.area, c3.area];
              const sizeCons = Math.max(...areas) / Math.max(1, Math.min(...areas));
              if (sizeCons > 3.5) continue;

              // Kiểm chứng mặt giấy trắng/xám trung tính bên trong tứ giác (loại hoàn toàn mặt bàn/ga giường màu!)
              const paperSamples = [];
              let neutralInsideCnt = 0;
              for (let iu = 0.2; iu <= 0.81; iu += 0.15) {
                for (let iv = 0.2; iv <= 0.81; iv += 0.15) {
                  const pxI = (1 - iu) * (1 - iv) * qPx[0].x + iu * (1 - iv) * qPx[1].x + iu * iv * qPx[2].x + (1 - iu) * iv * qPx[3].x;
                  const pyI = (1 - iu) * (1 - iv) * qPx[0].y + iu * (1 - iv) * qPx[1].y + iu * iv * qPx[2].y + (1 - iu) * iv * qPx[3].y;
                  const ix = Math.round(pxI), iy = Math.round(pyI);
                  if (ix >= 0 && ix < sw && iy >= 0 && iy < sh) {
                    const idxP = iy * sw + ix;
                    paperSamples.push(gray[idxP]);
                    if (chroma[idxP] < 38) neutralInsideCnt++;
                  }
                }
              }
              if (paperSamples.length < 10) continue;
              if ((neutralInsideCnt / paperSamples.length) < 0.72) continue;
              paperSamples.sort((a, b) => a - b);
              const paperMed = paperSamples[Math.floor(paperSamples.length * 0.55)];
              const markersMean = (c0.meanIn + c1.meanIn + c2.meanIn + c3.meanIn) / 4;
              if (paperMed < 115 || (paperMed - markersMean) < 42) continue;

              const angErr = (Math.abs(angs[0] - 90) + Math.abs(angs[1] - 90) + Math.abs(angs[2] - 90) + Math.abs(angs[3] - 90)) / 90;
              const avgFill = (c0.fill + c1.fill + c2.fill + c3.fill) / 4;
              const contrastBonus = Math.min(2.5, (paperMed - markersMean) / 55);
              const score = (areaQ / roiPxArea) * 4.2 + avgFill * 2.0 + contrastBonus - angErr * 4.5 - (wSym - 1) * 3.0 - (hSym - 1) * 3.0 - Math.log(Math.max(1, sizeCons)) * 0.8;
              if (score > bestScore) {
                bestScore = score;
                bestCombo = [c0, c1, c2, c3];
                bestMeta = { areaRatio: areaQ / roiPxArea, angs, wSym, hSym, qPx };
              }
            }
          }
        }
      }

      if (bestCombo && bestMeta) {
        validQuad = true;
        paperVerified = true;
        finalRel = bestCombo.map((c) => ({ x: c.relX, y: c.relY }));
        finalPx = bestMeta.qPx;
        tiltDeg = estimateTiltDeg(finalPx);
        sharpness = Math.round(computeQuadLaplacianSharpness(gray, sw, sh, finalPx));

        const maxAngDev = Math.max(
          Math.abs(bestMeta.angs[0] - 90), Math.abs(bestMeta.angs[1] - 90),
          Math.abs(bestMeta.angs[2] - 90), Math.abs(bestMeta.angs[3] - 90)
        );
        const clippedEdge = finalRel.some((p) => p.x < 0.012 || p.x > 0.988 || p.y < 0.045 || p.y > 0.988);

        // KIỂM ĐỊNH CHẶT 4 TIÊU CHÍ HÌNH ẢNH TRƯỚC KHI CHO PHÉP CHỤP:
        if (clippedEdge) {
          failReason = 'clipped';
          failMessage = '⚠ Phiếu sát mép — Đưa khung giấy vào trọn bên trong';
        } else if (bestMeta.areaRatio < 0.22) {
          failReason = 'too_far';
          failMessage = '⚠ Phiếu còn nhỏ/xa — Đưa điện thoại lại gần phiếu hơn';
        } else if (Math.abs(tiltDeg) > 7.5 || maxAngDev > 12 || bestMeta.wSym > 1.18 || bestMeta.hSym > 1.18) {
          failReason = 'tilted';
          failMessage = `⚠ Phiếu đang nghiêng (${Math.abs(tiltDeg).toFixed(1)}°) — Cầm thẳng song song mặt giấy`;
        } else if (sharpness < 180) {
          failReason = 'blurry';
          failMessage = '⚠ Ảnh còn mờ — Giữ chắc tay để Camera lấy nét rõ';
        } else {
          qualityPassed = true;
        }
      }
    }

    return {
      foundRel: finalRel,
      hits,
      validQuad,
      qualityPassed,
      paperVerified,
      failReason,
      failMessage,
      sharpness,
      tiltDeg
    };
  }

  // Tự động phân tích mẫu phiếu vừa tải từ máy tính để tự điền thông số căn chỉnh (0 cần gõ tay X0/X1/Y0/Y1!)
  function autoCalibrateUploadedTemplate(imgCanvas, corners) {
    const warp = warpPerspectiveToStandard(imgCanvas, corners, null);
    const { gray, RW, RH, padX, padY, innerW, innerH } = warp;
    const disc = autoDiscoverSheetGrid(gray, RW, RH, padX, padY, innerW, innerH);
    if (!disc) return null;

    const p1AllCols = disc.p1Blocks.flatMap((b) => b.cols);
    const p1AllRows = disc.p1Blocks[0].rows;
    const p1Box = {
      x0: Math.round(Math.min(...p1AllCols) * 1000) / 1000,
      x1: Math.round(Math.max(...p1AllCols) * 1000) / 1000,
      y0: Math.round(Math.min(...p1AllRows) * 1000) / 1000,
      y1: Math.round(Math.max(...p1AllRows) * 1000) / 1000
    };
    const sbdBox = disc.sbdCols.length
      ? {
          x0: Math.round(Math.min(...disc.sbdCols) * 1000) / 1000,
          x1: Math.round(Math.max(...disc.sbdCols) * 1000) / 1000,
          y0: disc.headerRows ? Math.round(disc.headerRows[0] * 1000) / 1000 : 0.08,
          y1: disc.headerRows ? Math.round(disc.headerRows[disc.headerRows.length - 1] * 1000) / 1000 : 0.27
        }
      : { x0: 0.70, x1: 0.85, y0: 0.08, y1: 0.27 };
    const codeBox = disc.codeCols4
      ? {
          x0: Math.round(Math.min(...disc.codeCols4) * 1000) / 1000,
          x1: Math.round(Math.max(...disc.codeCols4) * 1000) / 1000,
          y0: disc.headerRows ? Math.round(disc.headerRows[0] * 1000) / 1000 : 0.08,
          y1: disc.headerRows ? Math.round(disc.headerRows[disc.headerRows.length - 1] * 1000) / 1000 : 0.27
        }
      : { x0: 0.90, x1: 0.97, y0: 0.08, y1: 0.27 };

    return {
      maxP1: disc.p1Blocks.reduce((s, b) => s + b.rows.length, 0),
      p1BlockCount: disc.p1Blocks.length,
      sbdDigits: disc.sbdCols.length,
      hasSbdGrid: disc.sbdCols.length > 0,
      p1Box, sbdBox, codeBox,
      detectedP1Blocks: disc.p1Blocks,
      detectedSbdCols: disc.sbdCols,
      detectedCodeCols: disc.codeCols4,
      detectedHeaderRows: disc.headerRows,
      bubbleR: disc.bubbleR
    };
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

    if (template.sbdCols && template.sbdCols.length) {
      const sbdStr = String(student ? student.id : '00025001').replace(/\D/g, '').padStart(template.sbdCols.length, '0').slice(-template.sbdCols.length);
      template.sbdCols.forEach((u, i) => {
        const d = parseInt(sbdStr[i], 10);
        if (!isNaN(d) && template.headerRows[d] !== undefined) fillCircle(u, template.headerRows[d], sr);
      });
    }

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
      if (idx === 4) return;
      if (idx === 2) {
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

  window.HKNOMR = {
    P3_SYMBOLS,
    computeHomography,
    computeHomographyMap,
    projectPoint,
    orderQuadCorners,
    detectCornerMarkers,
    autoOrientAndDetectCorners,
    warpPerspectiveToStandard,
    autoDiscoverSheetGrid,
    autoCalibrateUploadedTemplate,
    analyzeSheet,
    drawOverlay,
    detectCameraTargetZones: detectTnCameraTargetZones,
    detectTnCameraTargetZones,
    renderDemoFilledOnTemplate
  };
})();
