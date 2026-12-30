/*
 * 착장안 별표 도우미 - 인쇄용 PDF
 * 착장안 흰 보드(프레임)를 A4 세로 한 장씩, 사진은 원본 화질 그대로 넣어 PDF로 만듭니다.
 *   - 칸 격자: 선(벡터)으로 그려서 선명하게
 *   - 사진: 보드에 올린 원본 이미지를 그대로 넣음
 *   - 글씨(제품명·⭐·이전시즌·🟢·컬러 태그): 300dpi 투명 그림으로 사진 위에 겹침
 */
(function (global) {
  'use strict';
  const C = global.OutfitCore;
  const api = C.api;

  const DPI = 300;
  const MM2PX = DPI / 25.4;

  let jsPDFLoaded = null;
  function loadJsPDF() {
    if (global.jspdf) return Promise.resolve(global.jspdf.jsPDF);
    if (!jsPDFLoaded) {
      jsPDFLoaded = new Promise((resolve, reject) => {
        const s = document.createElement('script');
        s.src = 'https://cdnjs.cloudflare.com/ajax/libs/jspdf/2.5.1/jspdf.umd.min.js';
        s.onload = () => resolve(global.jspdf.jsPDF);
        s.onerror = () => reject(new Error('PDF 도구를 불러오지 못했어요. 인터넷 연결을 확인해 주세요.'));
        document.head.appendChild(s);
      });
    }
    return jsPDFLoaded;
  }

  function loadImage(src) {
    return new Promise((resolve, reject) => {
      const im = new Image();
      im.onload = () => resolve(im);
      im.onerror = () => reject(new Error('사진을 읽지 못했어요.'));
      im.src = src;
    });
  }

  function decode(html) {
    const t = document.createElement('textarea');
    t.innerHTML = html;
    return t.value;
  }

  // 미로 글씨(HTML)를 줄 단위로 나눕니다. 각 줄에 굵게 여부와 배경색을 기억해요.
  function parseText(content) {
    const doc = new DOMParser().parseFromString('<div>' + (content || '') + '</div>', 'text/html');
    const root = doc.body.firstChild;
    const lines = [];
    const blocks = root.querySelectorAll('p, li');
    const list = blocks.length ? [...blocks] : [root];
    for (const b of list) {
      const parts = b.innerHTML.split(/<br\s*\/?>/i);
      for (const part of parts) {
        const d = new DOMParser().parseFromString('<div>' + part + '</div>', 'text/html').body.firstChild;
        const text = decode(d.textContent || '').trim();
        if (!text) continue;
        const bold = !!d.querySelector('strong, b');
        let bg = null, color = null;
        d.querySelectorAll('[style]').forEach((el) => {
          const st = el.getAttribute('style') || '';
          const m = st.match(/background-color:\s*([^;]+)/i);
          if (m) bg = m[1].trim();
          const c = st.match(/(?:^|;)\s*color:\s*([^;]+)/i);
          if (c) color = c[1].trim();
        });
        lines.push({ text, bold, bg, color });
      }
    }
    return lines;
  }

  // 원본 사진을 가져와요. 미로 요청 한도에 걸리면 잠깐 기다렸다 다시 시도해요.
  async function originalOf(im) {
    let last;
    for (let k = 0; k < 6; k++) {
      try { return await im.getDataUrl('original'); } catch (e) {
        last = e;
        // 요청 한도면 15초, 그 밖의 일시적인 오류면 3초 기다렸다가 다시 시도해요. (일반 오류는 3번까지)
        if (/rate limit/i.test((e && e.message) || '')) { await C.sleep(15000); continue; }
        if (k >= 2) break;
        await C.sleep(3000);
      }
    }
    throw last || new Error('원본을 받지 못했어요');
  }

  // 이번 PDF에서 사진을 원본 화질로 넣었는지 세어 둬요. (패널에 결과로 보여 줘요)
  let STATS = { orig: 0, low: 0, minPx: Infinity };

  // 원본이 인쇄 크기보다 훨씬 크면 파일이 너무 커져서, 인쇄 크기 기준 450dpi로 맞춰 줄여요. (눈으로는 원본과 차이가 없어요)
  const PRINT_DPI = 600;
  async function fitForPrint(dataUrl, wMm, hMm, crop) {
    const im = await loadImage(dataUrl);
    const c = crop || { sx: 0, sy: 0, sw: im.naturalWidth, sh: im.naturalHeight };
    const full = c.sx === 0 && c.sy === 0 && c.sw === im.naturalWidth && c.sh === im.naturalHeight;
    let tw = Math.max(1, Math.round(wMm / 25.4 * PRINT_DPI)), th = Math.max(1, Math.round(hMm / 25.4 * PRINT_DPI));
    if (full && im.naturalWidth <= tw * 1.2) return { data: dataUrl, im };
    // 원본보다 크게 늘리지는 않아요 (늘려도 화질이 좋아지지 않아요)
    if (c.sw < tw) { th = Math.round(th * c.sw / tw); tw = Math.round(c.sw); }
    // 한 번에 크게 줄이면 흐려져서, 반씩 여러 번 나눠 줄여요.
    let src = im, sx = c.sx, sy = c.sy, sw = c.sw, sh = c.sh;
    while (sw / 2 > tw * 1.05) {
      const w2 = Math.round(sw / 2), h2 = Math.round(sh / 2);
      const t = document.createElement('canvas');
      t.width = w2; t.height = h2;
      const tg = t.getContext('2d');
      tg.fillStyle = '#fff'; tg.fillRect(0, 0, w2, h2);
      tg.imageSmoothingQuality = 'high';
      tg.drawImage(src, sx, sy, sw, sh, 0, 0, w2, h2);
      src = t; sx = 0; sy = 0; sw = w2; sh = h2;
    }
    const cv = document.createElement('canvas');
    cv.width = tw; cv.height = th;
    const g = cv.getContext('2d');
    g.fillStyle = '#fff'; g.fillRect(0, 0, tw, th);
    g.imageSmoothingQuality = 'high';
    g.drawImage(src, sx, sy, sw, sh, 0, 0, tw, th);
    return { data: cv.toDataURL('image/jpeg', 0.95), im: cv };
  }

  // 사진 둘레의 흰 여백을 찾아요. 확대할 때 이 여백을 잘라내서 제품이 더 크게 보이게 해요.
  async function whiteTrim(dataUrl) {
    const im = await loadImage(dataUrl);
    const W = im.naturalWidth, H = im.naturalHeight;
    const k = Math.min(1, 400 / Math.max(W, H));
    const w = Math.max(1, Math.round(W * k)), h = Math.max(1, Math.round(H * k));
    const cv = document.createElement('canvas');
    cv.width = w; cv.height = h;
    const g = cv.getContext('2d');
    g.fillStyle = '#fff'; g.fillRect(0, 0, w, h);
    g.drawImage(im, 0, 0, w, h);
    const d = g.getImageData(0, 0, w, h).data;
    let x0 = w, y0 = h, x1 = -1, y1 = -1;
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      if (d[i] < 238 || d[i + 1] < 238 || d[i + 2] < 238) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
    }
    const fullBox = { sx: 0, sy: 0, sw: W, sh: H };
    if (x1 < 0) return fullBox;
    const m = Math.round(Math.max(w, h) * 0.02); // 가장자리가 잘리지 않게 조금 남겨요
    x0 = Math.max(0, x0 - m); y0 = Math.max(0, y0 - m); x1 = Math.min(w - 1, x1 + m); y1 = Math.min(h - 1, y1 + m);
    const box = { sx: x0 / k, sy: y0 / k, sw: (x1 - x0 + 1) / k, sh: (y1 - y0 + 1) / k };
    box.sw = Math.min(box.sw, W - box.sx); box.sh = Math.min(box.sh, H - box.sy);
    if (box.sw * box.sh > W * H * 0.95) return fullBox;
    return box;
  }

  async function rawOf(im) {
    try { const d = await originalOf(im); STATS.orig++; return d; } catch (e) {
      STATS.low++;
      return await im.getDataUrl('preview');
    }
  }

  async function getAll(ids) {
    const out = [];
    for (let k = 0; k < ids.length; k += 500) out.push(...(await api.get({ id: ids.slice(k, k + 500) })));
    return out;
  }

  // ---------- 프레임 읽기 ----------
  // 프레임 안 요소와 칸 격자(가로줄=행, 세로줄=열)를 읽어 둡니다.
  // 칸 격자 도형(채움 없는 사각형)만 격자로 봐요. 색이 깔린 도형(착장 열 하이라이트 등)은 격자가 아니에요.
  const isGrid = (k) => k.type === 'shape' && !(k.style && k.style.fillColor && k.style.fillColor !== 'transparent' && (k.style.fillOpacity == null || k.style.fillOpacity > 0));
  async function frameData(frame) {
    const kids = (await getAll(frame.childrenIds)).filter((k) => k.x != null);
    // 착장 열에 색을 채운(하이라이트) 격자 도형도 격자로 읽어요. 같은 자리에 겹친 도형은 하나로 봐요.
    const sh = kids.filter((k) => k.type === 'shape');
    const small = sh.filter((k) => k.width < frame.width * 0.5 && k.height < frame.height * 0.5);
    const need = small.length >= 30 ? 3 : 1; // 칸 하나짜리 격자면 3개 이상 겹친 경계만 줄로 봐요
    const uniq = (list) => {
      const m = new Map();
      for (const r of list) { const k = Math.round(r[0] / 4) + ':' + Math.round(r[1] / 4); const e = m.get(k) || { r, n: 0 }; e.n++; m.set(k, e); }
      return [...m.values()].filter((e) => e.n >= need).map((e) => e.r).sort((a, b) => a[0] - b[0]);
    };
    const rows = uniq(sh.filter((k) => k.height < frame.height * 0.5 && (need > 1 ? k.width < frame.width * 0.5 : k.width > frame.width * 0.8)).map((r) => [r.y - r.height / 2, r.y + r.height / 2]));
    const cols = uniq(sh.filter((k) => k.width < frame.width * 0.5 && (need > 1 ? k.height < frame.height * 0.5 : k.height > frame.height * 0.5)).map((c) => [c.x - c.width / 2, c.x + c.width / 2]));
    // 맨 위 행이 다른 행보다 많이 낮으면 머리글 행으로 봐요.
    const hs = rows.map((r) => r[1] - r[0]).sort((a, b) => a - b);
    const med = hs.length ? hs[Math.floor(hs.length / 2)] : 0;
    const header = rows.length > 1 && rows[0][1] - rows[0][0] < med * 0.6 ? rows[0] : null;
    const itemRows = header ? rows.slice(1) : rows;
    return { frame, kids, rows, cols, header, itemRows };
  }

  // 인쇄할 세로 범위: 머리글 행 위부터, 칸 수(rowsKeep)만큼의 행 아래까지.
  function yRange(fd, rowsKeep) {
    if (!fd.rows.length) {
      let y0 = Infinity, y1 = -Infinity;
      for (const k of fd.kids) { y0 = Math.min(y0, k.y - (k.height || 0) / 2); y1 = Math.max(y1, k.y + (k.height || 0) / 2); }
      return isFinite(y0) ? [y0, y1] : [0, fd.frame.height];
    }
    const y0 = fd.rows[0][0];
    const keep = rowsKeep && fd.itemRows.length > rowsKeep ? fd.itemRows[rowsKeep - 1] : fd.itemRows[fd.itemRows.length - 1] || fd.rows[fd.rows.length - 1];
    return [y0, keep[1]];
  }

  // 한 열(착장)에 내용이 있는지 (격자 도형 말고)
  function colHasContent(fd, col, y0, y1) {
    return fd.kids.some((k) => k.type !== 'shape' && k.x >= col[0] && k.x < col[1] && k.y >= y0 && k.y <= y1);
  }

  // ---------- 페이지 ----------
  function newPage(doc, paper, first) {
    if (!first) doc.addPage(paper.format, paper.orientation);
    const cv = document.createElement('canvas');
    cv.width = Math.round(paper.w * MM2PX); cv.height = Math.round(paper.h * MM2PX);
    const g = cv.getContext('2d');
    g.textBaseline = 'middle';
    return { doc, paper, cv, g, used: false, placed: [], shapes: [] };
  }
  function finishPage(page, wantPreview) {
    if (page.used) page.doc.addImage(page.cv.toDataURL('image/png'), 'PNG', 0, 0, page.paper.w, page.paper.h, undefined, 'FAST');
    if (!wantPreview) return null;
    const k = 150 / 25.4, pv = document.createElement('canvas');
    pv.width = Math.round(page.paper.w * k); pv.height = Math.round(page.paper.h * k);
    const g = pv.getContext('2d');
    g.fillStyle = '#fff'; g.fillRect(0, 0, pv.width, pv.height);
    g.strokeStyle = '#1a1a1a'; g.lineWidth = 1;
    for (const r of page.shapes) g.strokeRect(r[0] * k, r[1] * k, r[2] * k, r[3] * k);
    for (const p of page.placed) g.drawImage(p.im, p.box[0] * k, p.box[1] * k, p.box[2] * k, p.box[3] * k);
    g.drawImage(page.cv, 0, 0, pv.width, pv.height);
    return pv.toDataURL('image/jpeg', 0.85);
  }

  // 프레임의 한 영역(x0~x1, y0~y1)을 페이지의 (dx, dy) 위치에 s(mm/보드 단위) 배율로 그립니다.
  async function drawRegion(page, fd, reg, dx, dy, s, opts, onProgress) {
    const doc = page.doc;
    const textPt = opts.textPt, zoomPhoto = opts.zoomPhoto;
    const inReg = (k) => k.x >= reg.x0 && k.x < reg.x1 && k.y >= reg.y0 && k.y <= reg.y1;
    const kids = fd.kids.filter((k) => k.type === 'shape' || inReg(k));
    const X = (x) => dx + (x - reg.x0) * s, Y = (y) => dy + (y - reg.y0) * s;

    // 1) 칸 격자와 도형 (선으로, 영역 밖은 잘라서)
    // 색이 깔린 도형을 먼저 그려서 격자선이 그 위에 오게 해요.
    for (const pass of ['fill', 'line']) for (const sh of kids.filter((k) => k.type === 'shape')) {
      const st = sh.style || {};
      const l0 = Math.max(sh.x - sh.width / 2, reg.x0), r0 = Math.min(sh.x + sh.width / 2, reg.x1);
      const t0 = Math.max(sh.y - sh.height / 2, reg.y0), b0 = Math.min(sh.y + sh.height / 2, reg.y1);
      if (r0 - l0 < 1 || b0 - t0 < 1) continue;
      const l = X(l0), t = Y(t0), w = (r0 - l0) * s, h = (b0 - t0) * s;
      const fill = st.fillColor && st.fillColor !== 'transparent' && (st.fillOpacity == null || st.fillOpacity > 0) ? st.fillColor : null;
      if (fill && pass === 'fill') {
        // 반투명 채움은 흰 종이 위 색으로 섞어서 칠해요.
        const op = st.fillOpacity == null ? 1 : Number(st.fillOpacity);
        const m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(fill);
        if (m && op < 1) doc.setFillColor(...[1, 2, 3].map((i) => Math.round(255 - (255 - parseInt(m[i], 16)) * op)));
        else doc.setFillColor(fill);
        doc.rect(l, t, w, h, 'F');
      }
      if (pass === 'line' && st.borderColor && st.borderColor !== 'transparent' && (st.borderWidth || 0) > 0 && st.borderOpacity !== 0) {
        doc.setDrawColor(st.borderColor);
        doc.setLineWidth(Math.max(0.15, (st.borderWidth || 1) * s));
        doc.rect(l, t, w, h, 'S');
        page.shapes.push([l, t, w, h]);
      }
    }

    const imgs = kids.filter((k) => k.type === 'image');
    const texts = kids.filter((k) => k.type === 'text' || k.type === 'sticky_note');
    const PT = 0.3528; // 1pt = 0.3528mm
    const capPt = textPt || null;
    const relayout = !!(capPt || zoomPhoto);
    const meas = document.createElement('canvas').getContext('2d');
    const FONT = '"Noto Sans KR", "Apple SD Gothic Neo", "Malgun Gothic", sans-serif';
    const rows = fd.rows, cols = fd.cols;
    const smallest = (list, v) => list.filter((r) => v >= r[0] && v < r[1]).sort((p, q) => (p[1] - p[0]) - (q[1] - q[0]))[0];
    const isMark = (str) => !str || str.includes('⭐') || str === '이전시즌' || str.replace(/\s/g, '') === '캐리재촬영' || /^[\u{1F7E0}-\u{1F7EB}\u{1F534}-\u{1F535}\u26AA\u26AB]$/u.test(str);
    const plain = (t) => parseText(t.content).map((l) => l.text).join(' ').trim();

    // 줄 나누기: '_' 뒤나 띄어쓰기에서 먼저 꺾고, 안 되면 글자 단위로 꺾어요.
    function wrap(text, fontMm, bold, maxMm) {
      meas.font = (bold ? '700 ' : '400 ') + (fontMm * 100) + 'px ' + FONT;
      const W = (q) => meas.measureText(q).width / 100;
      if (W(text) <= maxMm) return [text];
      for (let i = text.length - 1; i > 0; i--) {
        if (text[i - 1] !== '_' && text[i - 1] !== ' ') continue;
        const a1 = text.slice(0, i).trim(), b1 = text.slice(i).trim();
        if (W(a1) <= maxMm && W(b1) <= maxMm) return [a1, b1];
      }
      let cut = 1;
      while (cut < text.length && W(text.slice(0, cut + 1)) <= maxMm) cut++;
      return [text.slice(0, cut).trim(), ...wrap(text.slice(cut).trim(), fontMm, bold, maxMm)];
    }

    // 2) 확대할 때: 제품명을 찾아 칸 안에 다시 배치하고, 사진을 칸에 꽉 차게 키워요.
    const layout = new Map();
    const capDraw = [];
    const handledText = new Set();
    const fixedPos = new Map(); // 이전시즌 태그 id -> PDF에서 놓을 자리
    let prepared = 0;
    for (const im of imgs) {
      const box = [X(im.x - im.width / 2), Y(im.y - im.height / 2), im.width * s, im.height * s];
      layout.set(im.id, { box, moved: false });
      if (!relayout) continue;
      const bottom = im.y + im.height / 2;
      const cands = texts.filter((t) => !isMark(plain(t)) && (im.groupId ? t.groupId === im.groupId : true) &&
        Math.abs(t.x - im.x) < Math.max(im.width * 0.6, 200) && t.y > bottom - 30 && t.y < bottom + 250).sort((p, q) => p.y - q.y);
      const cap = cands[0];
      const row = smallest(rows, im.y), col = smallest(cols, im.x);
      if (!cap || !row || !col) continue;
      const cellTop = Y(row[0]), cellBottom = Y(row[1]);
      const cellW = (col[1] - col[0]) * s, cellCx = X((col[0] + col[1]) / 2);
      const lines = parseText(cap.content);
      const bold = lines.some((l) => l.bold);
      const text = lines.map((l) => l.text).join(' ');
      const boardPt = ((cap.style && cap.style.fontSize) || 36) * s / PT;
      let pt = capPt || boardPt, wl;
      for (;;) {
        wl = wrap(text, pt * PT, bold, cellW * 0.94);
        if (wl.length <= 3 || pt <= Math.min(4, boardPt)) break;
        pt -= 0.5;
      }
      const fmm = pt * PT, lh = fmm * 1.2, gap = 0.4, capH = lh * wl.length;
      const L = layout.get(im.id);
      let capCx, capTop;
      if (zoomPhoto) {
        let raw = null, crop = null;
        try { raw = await rawOf(im); crop = await whiteTrim(raw); } catch (e) { /* 확대 없이 */ }
        prepared++;
        if (onProgress) onProgress(prepared, imgs.length);
        const aspect = crop ? crop.sw / crop.sh : im.width / im.height;
        // 이전시즌 태그는 보드처럼 사진 윗선에 걸치게 놓아요. (넥라인을 덜 가리게)
        const ptag = texts.filter((t) => (plain(t) === '이전시즌' || plain(t).replace(/\s/g, '') === '캐리재촬영') && Math.abs(t.x - im.x) < im.width / 2 + 80 &&
          t.y >= im.y - im.height / 2 - 200 && t.y <= im.y + im.height / 2 + 80).sort((p, q) => Math.abs(p.y - im.y) - Math.abs(q.y - im.y))[0];
        const tagH = ptag ? ((ptag.style && ptag.style.fontSize) || 53) * s * 1.25 : 0;
        const tagSpace = ptag ? tagH * 0.35 + 0.2 : 0;
        const availTop = cellTop + 0.6 + tagSpace, availBot = cellBottom - 0.5 - gap - capH, availW = cellW * 0.92;
        let h = Math.max(1, availBot - availTop), w = h * aspect;
        if (w > availW) { w = availW; h = w / aspect; }
        Object.assign(L, { moved: true, raw, crop, box: [cellCx - w / 2, availBot - h, w, h] });
        if (ptag) fixedPos.set(ptag.id, { x: cellCx, y: (availBot - h) + tagH * 0.15 });
        capCx = cellCx; capTop = availBot + gap;
      } else {
        const maxImgH = cellBottom - 0.5 - box[1] - gap - capH;
        const ratio = Math.max(0.5, Math.min(1, maxImgH / box[3]));
        const ox = box[0] + box[2] / 2;
        Object.assign(L, { moved: ratio < 1, box: [ox - box[2] * ratio / 2, box[1], box[2] * ratio, box[3] * ratio] });
        capCx = ox; capTop = box[1] + box[3] * ratio + gap;
      }
      capDraw.push({ lines: wl, fmm, lh, bold, color: (cap.style && cap.style.color) || '#1a1a1a', cx: capCx, top: capTop });
      handledText.add(cap.id);
    }

    // 3) 사진 (원본 화질)
    let done = 0;
    for (const im of imgs) {
      const L = layout.get(im.id), box = L.box;
      try {
        const raw = L.raw || await rawOf(im);
        const fit = await fitForPrint(raw, box[2], box[3], L.crop);
        STATS.minPx = Math.min(STATS.minPx, Math.round((fit.im.naturalWidth || fit.im.width) / (box[2] / 25.4)));
        const fmt = /^data:image\/png/i.test(fit.data) ? 'PNG' : 'JPEG';
        doc.addImage(fit.data, fmt, box[0], box[1], box[2], box[3], undefined, 'FAST');
        page.placed.push({ box, im: fit.im });
      } catch (e) { /* 이 사진은 건너뜀 */ }
      done++;
      if (onProgress) onProgress(done, imgs.length);
    }

    // 사진을 키웠으면, 사진 위의 표시(⭐·🟢·이전시즌·컬러 태그)도 사진을 따라 옮겨요. (크기는 그대로)
    const follow = (t) => {
      for (const im of imgs) {
        const L = layout.get(im.id);
        if (!L.moved) continue;
        const l = im.x - im.width / 2, tp = im.y - im.height / 2;
        if (t.x >= l - 80 && t.x <= l + im.width + 80 && t.y >= tp - 80 && t.y <= tp + im.height) {
          const u = (t.x - l) / im.width, v = (t.y - tp) / im.height;
          return { x: L.box[0] + u * L.box[2], y: L.box[1] + v * L.box[3], bottom: L.box[1] + L.box[3] };
        }
      }
      return null;
    };

    // 4) 글씨는 페이지 공용 300dpi 투명 그림에 그려요.
    if (texts.length || capDraw.length) page.used = true;
    const g = page.g;
    const px = (mm) => mm * MM2PX;
    for (const t of texts) {
      if (handledText.has(t.id)) continue;
      const st = t.style || {};
      const lines = parseText(t.content);
      if (!lines.length) continue;
      let fsMm = (st.fontSize || 14) * s;
      const mark = isMark(lines.map((l) => l.text).join(' ').trim());
      if (capPt && !mark) fsMm = Math.max(fsMm, capPt * PT * 0.75);
      const fs = px(fsMm);
      const lh = fs * 1.25;
      const boxW = px((t.width || 0) * s);
      const pos = fixedPos.get(t.id) || follow(t);
      const cx = px(pos ? pos.x : X(t.x)), cy = px(pos ? pos.y : Y(t.y));
      const align = st.textAlign || 'left';
      let top = cy - (lh * lines.length) / 2;
      const imgBottom = pos ? pos.bottom : (() => { const im = imgs.find((q) => Math.abs(q.x - t.x) < q.width / 2 && t.y > q.y - q.height / 2 && t.y < q.y + q.height / 2); return im ? layout.get(im.id).box[1] + layout.get(im.id).box[3] : null; })();
      if (relayout && imgBottom != null && !mark) {
        const over = top + lh * lines.length - px(imgBottom - 0.3);
        if (over > 0) top -= over;
      }
      lines.forEach((ln, i) => {
        g.font = (ln.bold ? '700 ' : '400 ') + fs + 'px ' + FONT;
        const tw = g.measureText(ln.text).width;
        let x;
        if (align === 'center' || relayout) x = cx - tw / 2;
        else if (align === 'right') x = cx + boxW / 2 - tw;
        else x = cx - boxW / 2;
        const y = top + i * lh;
        if (ln.bg) { g.fillStyle = ln.bg; g.fillRect(x - fs * 0.1, y + lh * 0.05, tw + fs * 0.2, lh * 0.95); }
        g.fillStyle = ln.color || st.color || '#1a1a1a';
        g.fillText(ln.text, x, y + lh / 2);
      });
    }
    for (const c of capDraw) {
      const fs = px(c.fmm), lh = px(c.lh);
      g.font = (c.bold ? '700 ' : '400 ') + fs + 'px ' + FONT;
      g.fillStyle = c.color;
      c.lines.forEach((ln, i) => {
        const tw = g.measureText(ln).width;
        g.fillText(ln, px(c.cx) - tw / 2, px(c.top) + i * lh + lh / 2);
      });
    }
  }

  const PAPERS = {
    a4: { format: 'a4', orientation: 'portrait', w: 210, h: 297, margin: 8 },
    a3: { format: 'a3', orientation: 'landscape', w: 420, h: 297, margin: 8 },
  };

  // 착장안을 PDF로 만듭니다.
  //  - opts.paper 'a4' (기본): 흰 보드 1개 = A4 세로 1장
  //  - opts.paper 'a3': A3 가로 한 장에 opts.perPage(기본 15)착장씩, 흰 보드를 착장 순서대로 이어 붙여요
  //  - opts.rows: 인쇄할 칸(행) 수. 9면 아래 2칸을 빼요. 비우면 전체
  //  - opts.textPt / opts.zoomPhoto: 확대 옵션
  async function makePdf(frames, fileName, onProgress, opts) {
    opts = opts || {};
    const JsPDF = await loadJsPDF();
    STATS = { orig: 0, low: 0, minPx: Infinity, cutImages: 0, pages: 0 };
    try { await document.fonts.load('700 40px "Noto Sans KR"'); } catch (e) { /* 기본 글꼴 사용 */ }
    // 용지: opts.paper가 없으면 흰 보드 모양에 맞춰 자동으로 골라요. 가로로 긴 보드(15착장) → A3 가로, 세로로 긴 보드 → A4 세로
    const fixedPaper = PAPERS[opts.paper] || null;
    const paperOf = (fd) => fixedPaper || (fd.frame.width > fd.frame.height ? PAPERS.a3 : PAPERS.a4);
    let paper = fixedPaper || PAPERS.a4;
    frames = [...frames].sort((a, b) => (a.x - a.width / 2) - (b.x - b.width / 2) || (a.y - b.y));
    const fds = [];
    for (const f of frames) fds.push(await frameData(f));

    // 페이지 목록 만들기: 각 페이지 = [{ fd, reg }] 조각들
    const pages = [];
    const PAD = 20;
    if (fixedPaper === PAPERS.a3 && opts.perPage) {
      const per = opts.perPage || 15;
      const colsAll = [];
      for (const fd of fds) {
        const [y0, y1] = yRange(fd, opts.rows);
        (fd.cols.length ? fd.cols : [[0, fd.frame.width]]).forEach((c) => colsAll.push({ fd, c, y0, y1, has: colHasContent(fd, c, y0, y1) }));
      }
      // 맨 뒤의 빈 착장(아직 안 쓴 칸)은 빼요.
      while (colsAll.length && !colsAll[colsAll.length - 1].has) colsAll.pop();
      for (let i = 0; i < colsAll.length; i += per) {
        const chunk = colsAll.slice(i, i + per);
        const slices = [];
        for (const c of chunk) {
          const last = slices[slices.length - 1];
          if (last && last.fd === c.fd && Math.abs(last.reg.x1 - c.c[0]) < 2) last.reg.x1 = c.c[1];
          else slices.push({ fd: c.fd, reg: { x0: c.c[0], x1: c.c[1], y0: c.y0, y1: c.y1 } });
        }
        pages.push({ slices, cols: per, paper: PAPERS.a3 });
      }
    } else {
      for (const fd of fds) {
        if (!fd.kids.some((k) => k.type === 'image')) continue; // 사진이 하나도 없는 빈 보드는 건너뛰어요
        const [y0, y1] = yRange(fd, opts.rows);
        const x0 = fd.cols.length ? fd.cols[0][0] : 0, x1 = fd.cols.length ? fd.cols[fd.cols.length - 1][1] : fd.frame.width;
        pages.push({ paper: paperOf(fd), slices: [{ fd, reg: { x0: Math.max(0, x0 - PAD), x1: Math.min(fd.frame.width, x1 + PAD), y0: Math.max(0, y0 - PAD), y1: Math.min(fd.frame.height, y1 + PAD) } }] });
      }
    }
    // 아래 칸을 빼서 인쇄에서 빠진 사진 수 (패널에 알려 줘요)
    if (opts.rows) {
      for (const fd of fds) {
        const [, y1] = yRange(fd, opts.rows);
        STATS.cutImages += fd.kids.filter((k) => k.type === 'image' && k.y > y1).length;
      }
    }
    if (!pages.length) throw new Error('인쇄할 착장이 없어요. 착장안 흰 보드에 사진이 있는지 확인해 주세요.');

    // 같은 용지끼리는 모든 페이지가 같은 배율이 되게 맞춰요(마지막 장이 덜 차도 크기가 같게).
    const scaleOf = new Map();
    for (const pg of pages) {
      const pp = pg.paper;
      const usableW = pp.w - pp.margin * 2, usableH = pp.h - pp.margin * 2;
      const w = pg.cols ? (pg.slices[0].fd.cols.length ? (pg.slices[0].fd.cols[0][1] - pg.slices[0].fd.cols[0][0]) * pg.cols : pg.slices.reduce((a, sl) => a + sl.reg.x1 - sl.reg.x0, 0))
        : pg.slices.reduce((a, sl) => a + sl.reg.x1 - sl.reg.x0, 0);
      const h = Math.max(...pg.slices.map((sl) => sl.reg.y1 - sl.reg.y0));
      scaleOf.set(pp, Math.min(scaleOf.has(pp) ? scaleOf.get(pp) : Infinity, usableW / w, usableH / h));
    }
    const doc = new JsPDF({ orientation: pages[0].paper.orientation, unit: 'mm', format: pages[0].paper.format, compress: true });

    let previewUrl = null;
    for (let i = 0; i < pages.length; i++) {
      const pg = pages[i];
      paper = pg.paper;
      const sAll = scaleOf.get(paper);
      const page = newPage(doc, paper, i === 0);
      const totalW = pg.slices.reduce((a, sl) => a + sl.reg.x1 - sl.reg.x0, 0) * sAll;
      const h = Math.max(...pg.slices.map((sl) => sl.reg.y1 - sl.reg.y0)) * sAll;
      // A3는 착장이 같은 자리에 오도록 왼쪽부터, A4는 가운데에 놓아요.
      let dx = pg.cols ? paper.margin : (paper.w - totalW) / 2;
      const dy = (paper.h - h) / 2;
      for (const sl of pg.slices) {
        await drawRegion(page, sl.fd, sl.reg, dx, dy, sAll, opts, (d, t) => onProgress && onProgress(i + 1, pages.length, d, t));
        dx += (sl.reg.x1 - sl.reg.x0) * sAll;
      }
      const pv = finishPage(page, i === 0 && opts.preview);
      if (pv) previewUrl = pv;
    }
    STATS.pages = pages.length;
    STATS.cellMm = Math.round((fds[0] && fds[0].cols.length ? (fds[0].cols[0][1] - fds[0].cols[0][0]) : 635) * scaleOf.get(pages[0].paper) * 10) / 10;
    STATS.paper = pages[0].paper === PAPERS.a3 ? 'A3 가로' : 'A4 세로';
    const blob = doc.output('blob');
    const url = URL.createObjectURL(blob);
    if (opts.noDownload) return { url, size: blob.size, pages: pages.length, blob, previewUrl, stats: STATS };
    try {
      const a = document.createElement('a');
      a.href = url; a.download = fileName; document.body.appendChild(a); a.click(); a.remove();
    } catch (e) { /* 링크로 대신 */ }
    return { url, size: blob.size, pages: pages.length, stats: STATS };
  }

  global.OutfitPdf = { makePdf };
})(window);
