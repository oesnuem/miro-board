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
    for (let k = 0; k < 6; k++) {
      try { return await im.getDataUrl('original'); } catch (e) {
        if (/rate limit/i.test((e && e.message) || '')) { await C.sleep(15000); continue; }
        throw e;
      }
    }
    throw new Error('요청 한도');
  }

  // 원본이 인쇄 크기보다 훨씬 크면 파일이 너무 커져서, 인쇄 크기 기준 450dpi로 맞춰 줄여요. (눈으로는 원본과 차이가 없어요)
  const PRINT_DPI = 450;
  async function fitForPrint(dataUrl, wMm, hMm) {
    const im = await loadImage(dataUrl);
    const tw = Math.max(1, Math.round(wMm / 25.4 * PRINT_DPI)), th = Math.max(1, Math.round(hMm / 25.4 * PRINT_DPI));
    if (im.naturalWidth <= tw * 1.2) return { data: dataUrl, im };
    const cv = document.createElement('canvas');
    cv.width = tw; cv.height = th;
    const g = cv.getContext('2d');
    g.fillStyle = '#fff'; g.fillRect(0, 0, tw, th);
    g.imageSmoothingQuality = 'high';
    g.drawImage(im, 0, 0, tw, th);
    return { data: cv.toDataURL('image/jpeg', 0.92), im };
  }

  async function getAll(ids) {
    const out = [];
    for (let k = 0; k < ids.length; k += 500) out.push(...(await api.get({ id: ids.slice(k, k + 500) })));
    return out;
  }

  // 프레임 하나를 PDF 한 페이지로 그립니다.
  async function drawFrame(doc, frame, onProgress, preview) {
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

    // 2) 사진 (원본 화질)
    const imgs = kids.filter((k) => k.type === 'image');
    let done = 0;
    const placed = [];
    for (const im of imgs) {
      const box = [X(im.x - im.width / 2), Y(im.y - im.height / 2), im.width * s, im.height * s];
      try {
        let raw;
        try { raw = await originalOf(im); } catch (e) { raw = await im.getDataUrl('preview'); }
        const fit = await fitForPrint(raw, box[2], box[3]);
        const fmt = /^data:image\/png/i.test(fit.data) ? 'PNG' : 'JPEG';
        doc.addImage(fit.data, fmt, box[0], box[1], box[2], box[3], undefined, 'FAST');
        placed.push({ box, im: fit.im });
      } catch (e) { /* 이 사진은 건너뜀 */ }
      done++;
      if (onProgress) onProgress(done, imgs.length);
    }
    let textLayer = null;
    const texts = kids.filter((k) => k.type === 'text' || k.type === 'sticky_note');
    if (texts.length) {
      const cw = Math.round(PAGE.w * MM2PX), ch = Math.round(PAGE.h * MM2PX);
      const cv = document.createElement('canvas');
      cv.width = cw; cv.height = ch;
      const g = cv.getContext('2d');
      const px = (mm) => mm * MM2PX;
      for (const t of texts) {
        const st = t.style || {};
        const lines = parseText(t.content);
        if (!lines.length) continue;
        const fs = px((st.fontSize || 14) * s);
        const lh = fs * 1.25;
        const boxW = px((t.width || 0) * s);
        const cx = px(X(t.x)), cy = px(Y(t.y));
        const align = st.textAlign || 'left';
        const top = cy - (lh * lines.length) / 2;
        lines.forEach((ln, i) => {
          g.font = (ln.bold ? '700 ' : '400 ') + fs + 'px "Noto Sans KR", "Apple SD Gothic Neo", "Malgun Gothic", sans-serif';
          const tw = g.measureText(ln.text).width;
          let x;
          if (align === 'center') x = cx - tw / 2;
          else if (align === 'right') x = cx + boxW / 2 - tw;
          else x = cx - boxW / 2;
          const y = top + i * lh;
          if (ln.bg) { g.fillStyle = ln.bg; g.fillRect(x - fs * 0.1, y + lh * 0.05, tw + fs * 0.2, lh * 0.95); }
          g.fillStyle = ln.color || st.color || '#1a1a1a';
          g.textBaseline = 'middle';
          g.fillText(ln.text, x, y + lh / 2);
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
    try { await document.fonts.load('700 40px "Noto Sans KR"'); } catch (e) { /* 기본 글꼴 사용 */ }
    const doc = new JsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4', compress: true });
    frames = [...frames].sort((a, b) => (a.x - a.width / 2) - (b.x - b.width / 2) || (a.y - b.y));
    let previewUrl = null;
    for (let i = 0; i < frames.length; i++) {
      if (i > 0) doc.addPage('a4', 'portrait');
      const pv = await drawFrame(doc, frames[i], (d, t) => onProgress && onProgress(i + 1, frames.length, d, t), i === 0 && opts && opts.preview);
      if (pv) previewUrl = pv;
    }
    const blob = doc.output('blob');
    const url = URL.createObjectURL(blob);
    // 내려받기를 시도하고, 막혀 있으면 새 창에서 열 수 있게 링크를 돌려줘요.
    if (opts && opts.noDownload) return { url, size: blob.size, pages: frames.length, blob, previewUrl };
    try {
      const a = document.createElement('a');
      a.href = url; a.download = fileName; document.body.appendChild(a); a.click(); a.remove();
    } catch (e) { /* 링크로 대신 */ }
    return { url, size: blob.size, pages: frames.length };
  }

  global.OutfitPdf = { makePdf };
})(window);
