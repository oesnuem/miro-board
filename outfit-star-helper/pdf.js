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

  const PAGE = { w: 210, h: 297, margin: 8 }; // mm, A4 세로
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

  // 프레임 하나를 PDF 한 페이지로 그립니다.
  async function drawFrame(doc, frame, onProgress, preview, textPt, zoomPhoto) {
    const kids = (await getAll(frame.childrenIds)).filter((k) => k.x != null);
    // 보드의 빈 여백은 빼고, 칸 격자와 내용이 있는 부분만 A4에 꽉 차게 맞춰요.
    let bx0 = Infinity, by0 = Infinity, bx1 = -Infinity, by1 = -Infinity;
    for (const k of kids) {
      const w = k.width || 0, h = k.height || 0;
      bx0 = Math.min(bx0, k.x - w / 2); by0 = Math.min(by0, k.y - h / 2);
      bx1 = Math.max(bx1, k.x + w / 2); by1 = Math.max(by1, k.y + h / 2);
    }
    if (!isFinite(bx0)) { bx0 = 0; by0 = 0; bx1 = frame.width; by1 = frame.height; }
    const pad = 20;
    bx0 = Math.max(0, bx0 - pad); by0 = Math.max(0, by0 - pad); bx1 = Math.min(frame.width, bx1 + pad); by1 = Math.min(frame.height, by1 + pad);
    const cw0 = bx1 - bx0, ch0 = by1 - by0;
    const s = Math.min((PAGE.w - PAGE.margin * 2) / cw0, (PAGE.h - PAGE.margin * 2) / ch0); // mm per board unit
    const ox = (PAGE.w - cw0 * s) / 2 - bx0 * s, oy = (PAGE.h - ch0 * s) / 2 - by0 * s;
    const X = (x) => ox + x * s, Y = (y) => oy + y * s;

    // 1) 칸 격자와 도형 (선으로)
    for (const sh of kids.filter((k) => k.type === 'shape')) {
      const st = sh.style || {};
      const l = X(sh.x - sh.width / 2), t = Y(sh.y - sh.height / 2), w = sh.width * s, h = sh.height * s;
      const fill = st.fillColor && st.fillColor !== 'transparent' && (st.fillOpacity == null || st.fillOpacity > 0) ? st.fillColor : null;
      if (fill) { doc.setFillColor(fill); doc.rect(l, t, w, h, 'F'); }
      if (st.borderColor && st.borderColor !== 'transparent' && (st.borderWidth || 0) > 0 && st.borderOpacity !== 0) {
        doc.setDrawColor(st.borderColor);
        doc.setLineWidth(Math.max(0.15, (st.borderWidth || 1) * s));
        doc.rect(l, t, w, h, 'S');
      }
    }

    // 2) 인쇄 글씨 크기를 키울 때: 제품명을 찾아 두 줄까지 꺾고, 그만큼 사진을 살짝 줄여 칸 안에 맞춰요.
    const imgs = kids.filter((k) => k.type === 'image');
    const texts = kids.filter((k) => k.type === 'text' || k.type === 'sticky_note');
    const PT = 0.3528; // 1pt = 0.3528mm
    const capPt = textPt || null;           // 제품명 글씨 키우기
    const relayout = !!(capPt || zoomPhoto); // 사진이나 글씨 중 하나라도 바꾸면 칸 안 배치를 다시 해요
    const meas = document.createElement('canvas').getContext('2d');
    const FONT = '"Noto Sans KR", "Apple SD Gothic Neo", "Malgun Gothic", sans-serif';
    const rows = kids.filter((k) => k.type === 'shape' && k.width > frame.width * 0.5).map((r) => [r.y - r.height / 2, r.y + r.height / 2]);
    const cols = kids.filter((k) => k.type === 'shape' && k.height > frame.height * 0.5).map((c) => [c.x - c.width / 2, c.x + c.width / 2]);
    const smallest = (list, v) => list.filter((r) => v >= r[0] && v < r[1]).sort((p, q) => (p[1] - p[0]) - (q[1] - q[0]))[0];
    const isMark = (str) => !str || str.includes('⭐') || str === '이전시즌' || /^[\u{1F7E0}-\u{1F7EB}\u{1F534}-\u{1F535}\u26AA\u26AB]$/u.test(str);
    const plain = (t) => parseText(t.content).map((l) => l.text).join(' ').trim();

    // 줄 나누기: '_' 뒤나 띄어쓰기에서 먼저 꺾고, 안 되면 글자 단위로 꺾어요.
    function wrap(text, fontMm, bold, maxMm) {
      // 아주 작은 크기는 브라우저가 정확히 재지 못해서, 100배로 재고 나눠요.
      meas.font = (bold ? '700 ' : '400 ') + (fontMm * 100) + 'px ' + FONT;
      const W = (q) => meas.measureText(q).width / 100;
      if (W(text) <= maxMm) return [text];
      // '_'나 띄어쓰기에서 꺾었을 때 둘 다 한 줄에 들어가면 그렇게, 아니면 한 줄을 꽉 채워서 꺾어요.
      for (let i = text.length - 1; i > 0; i--) {
        if (text[i - 1] !== '_' && text[i - 1] !== ' ') continue;
        const a1 = text.slice(0, i).trim(), b1 = text.slice(i).trim();
        if (W(a1) <= maxMm && W(b1) <= maxMm) return [a1, b1];
      }
      let cut = 1;
      while (cut < text.length && W(text.slice(0, cut + 1)) <= maxMm) cut++;
      return [text.slice(0, cut).trim(), ...wrap(text.slice(cut).trim(), fontMm, bold, maxMm)];
    }

    const layout = new Map(); // 사진 id -> { box, moved, crop, raw }
    const capDraw = [];        // 크게 그릴 제품명
    const handledText = new Set();
    const fixedPos = new Map(); // 이전시즌 태그 id -> PDF에서 놓을 자리 (사진 위쪽 바깥)
    let prepared = 0;
    for (const im of imgs) {
      const box = [X(im.x - im.width / 2), Y(im.y - im.height / 2), im.width * s, im.height * s];
      layout.set(im.id, { box, moved: false });
      if (!relayout) continue;
      // 이 사진의 제품명: 같은 그룹 또는 사진 바로 아래의 글씨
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
      // 글씨 크기는 모든 제품이 같게 두고, 긴 이름만 세 줄까지 꺾어요. (그래도 넘치면 그때만 조금 줄여요)
      // 글씨를 키우지 않을 때는 보드의 제품명 크기 그대로 써요.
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
        // 사진 확대: 흰 여백을 잘라내고, 칸 안에서 제품명 자리를 뺀 공간을 꽉 채워요.
        let raw = null, crop = null;
        try { raw = await rawOf(im); crop = await whiteTrim(raw); } catch (e) { /* 확대 없이 */ }
        prepared++;
        if (onProgress) onProgress(prepared, imgs.length);
        const aspect = crop ? crop.sw / crop.sh : im.width / im.height;
        // 이전시즌 태그는 보드처럼 사진 윗선에 걸치게 놓아요. (넥라인을 덜 가리게)
        const ptag = texts.filter((t) => plain(t) === '이전시즌' && Math.abs(t.x - im.x) < im.width / 2 + 80 &&
          t.y >= im.y - im.height / 2 - 200 && t.y <= im.y + im.height / 2 + 80).sort((p, q) => Math.abs(p.y - im.y) - Math.abs(q.y - im.y))[0];
        // 태그는 사진 윗선에 걸치게(위로 35%만 튀어나오게) 놓고, 튀어나오는 만큼만 위쪽 자리를 남겨요.
        const tagH = ptag ? ((ptag.style && ptag.style.fontSize) || 53) * s * 1.25 : 0;
        const tagSpace = ptag ? tagH * 0.35 + 0.2 : 0;
        const availTop = cellTop + 0.6 + tagSpace, availBot = cellBottom - 0.5 - gap - capH, availW = cellW * 0.92;
        let h = Math.max(1, availBot - availTop), w = h * aspect;
        if (w > availW) { w = availW; h = w / aspect; }
        Object.assign(L, { moved: true, raw, crop, box: [cellCx - w / 2, availBot - h, w, h] });
        if (ptag) fixedPos.set(ptag.id, { x: cellCx, y: (availBot - h) + tagH * 0.15 });
        capCx = cellCx; capTop = availBot + gap;
      } else {
        // 글씨만 키울 때: 사진은 그대로 두되, 제품명이 칸 밖으로 넘치면 그만큼만 사진을 줄여요.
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
    const placed = [];
    for (const im of imgs) {
      const L = layout.get(im.id), box = L.box;
      try {
        const raw = L.raw || await rawOf(im);
        const fit = await fitForPrint(raw, box[2], box[3], L.crop);
        // 실제로 종이에 찍히는 해상도(dpi) 중 가장 낮은 값을 기록해요.
        STATS.minPx = Math.min(STATS.minPx, Math.round((fit.im.naturalWidth || fit.im.width) / (box[2] / 25.4)));
        const fmt = /^data:image\/png/i.test(fit.data) ? 'PNG' : 'JPEG';
        doc.addImage(fit.data, fmt, box[0], box[1], box[2], box[3], undefined, 'FAST');
        placed.push({ box, im: fit.im });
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

    // 4) 글씨를 300dpi 투명 그림으로 그려서 위에 겹치기
    let textLayer = null;
    if (texts.length) {
      const cw = Math.round(PAGE.w * MM2PX), ch = Math.round(PAGE.h * MM2PX);
      const cv = document.createElement('canvas');
      cv.width = cw; cv.height = ch;
      const g = cv.getContext('2d');
      const px = (mm) => mm * MM2PX;
      g.textBaseline = 'middle';
      for (const t of texts) {
        if (handledText.has(t.id)) continue;
        const st = t.style || {};
        const lines = parseText(t.content);
        if (!lines.length) continue;
        let fsMm = (st.fontSize || 14) * s;
        // 확대할 때 컬러 태그 같은 글씨는 너무 작지 않게 하고, ⭐·🟢 같은 표시는 보드 크기 그대로 둬요.
        const mark = isMark(lines.map((l) => l.text).join(' ').trim());
        if (capPt && !mark) fsMm = Math.max(fsMm, capPt * PT * 0.75);
        const fs = px(fsMm);
        const lh = fs * 1.25;
        const boxW = px((t.width || 0) * s);
        const pos = fixedPos.get(t.id) || follow(t);
        const cx = px(pos ? pos.x : X(t.x)), cy = px(pos ? pos.y : Y(t.y));
        const align = st.textAlign || 'left';
        let top = cy - (lh * lines.length) / 2;
        // 사진 안의 태그가 커져서 사진 아래 제품명과 겹치지 않게, 사진 밖으로 나가면 위로 올려요.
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
      doc.addImage(cv.toDataURL('image/png'), 'PNG', 0, 0, PAGE.w, PAGE.h, undefined, 'FAST');
      textLayer = cv;
    }
    if (preview) {
      // 확인용: 한 장을 그림으로도 만들어 돌려줘요.
      const k = 150 / 25.4, pv = document.createElement('canvas');
      pv.width = Math.round(PAGE.w * k); pv.height = Math.round(PAGE.h * k);
      const g = pv.getContext('2d');
      g.fillStyle = '#fff'; g.fillRect(0, 0, pv.width, pv.height);
      g.strokeStyle = '#1a1a1a'; g.lineWidth = 1;
      for (const sh of kids.filter((q) => q.type === 'shape')) g.strokeRect(X(sh.x - sh.width / 2) * k, Y(sh.y - sh.height / 2) * k, sh.width * s * k, sh.height * s * k);
      for (const p of placed) g.drawImage(p.im, p.box[0] * k, p.box[1] * k, p.box[2] * k, p.box[3] * k);
      if (textLayer) g.drawImage(textLayer, 0, 0, pv.width, pv.height);
      return pv.toDataURL('image/jpeg', 0.85);
    }
    return null;
  }

  // 프레임들을 왼쪽 → 오른쪽 순서로 한 장씩 그려서 PDF 파일로 내려받습니다.
  async function makePdf(frames, fileName, onProgress, opts) {
    const JsPDF = await loadJsPDF();
    STATS = { orig: 0, low: 0, minPx: Infinity };
    try { await document.fonts.load('700 40px "Noto Sans KR"'); } catch (e) { /* 기본 글꼴 사용 */ }
    const doc = new JsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4', compress: true });
    frames = [...frames].sort((a, b) => (a.x - a.width / 2) - (b.x - b.width / 2) || (a.y - b.y));
    let previewUrl = null;
    for (let i = 0; i < frames.length; i++) {
      if (i > 0) doc.addPage('a4', 'portrait');
      const pv = await drawFrame(doc, frames[i], (d, t) => onProgress && onProgress(i + 1, frames.length, d, t), i === 0 && opts && opts.preview, opts && opts.textPt, opts && opts.zoomPhoto);
      if (pv) previewUrl = pv;
    }
    const blob = doc.output('blob');
    const url = URL.createObjectURL(blob);
    // 내려받기를 시도하고, 막혀 있으면 새 창에서 열 수 있게 링크를 돌려줘요.
    if (opts && opts.noDownload) return { url, size: blob.size, pages: frames.length, blob, previewUrl, stats: STATS };
    try {
      const a = document.createElement('a');
      a.href = url; a.download = fileName; document.body.appendChild(a); a.click(); a.remove();
    } catch (e) { /* 링크로 대신 */ }
    return { url, size: blob.size, pages: frames.length, stats: STATS };
  }

  global.OutfitPdf = { makePdf };
})(window);
