/*
 * 착장안 별표 도우미 - 시즌 보드 정리
 * 시즌 의류/ACC 보드의 제품마다
 *   - 제품명 캡션: Noto Sans 36, 가운데 정렬, 사진 가운데 아래, 한 줄로 보이도록 너비 확보
 *   - 사진 + 캡션 + 🟢(주력) + 컬러 주의 태그를 한 그룹으로 묶기 (안 묶여 있거나 빠진 게 있으면 다시 묶기)
 *   - 🟢는 착장안의 ⭐(왼쪽 위)와 겹치지 않도록 사진 오른쪽 위로 (왼쪽 가장자리와의 거리를 그대로 좌우만 뒤집어서)
 *   - (선택) 사진 크기 통일: 모든 사진을 같은 틀(기본 가로 540 × 세로 640) 안에 맞춥니다.
 *     착장안 한 칸(635 × 873)에 사진 + 제품명 + 태그가 여유 있게 들어가는 크기예요.
 *     사진 가운데를 기준으로 크기를 바꾸고 🟢·태그·캡션도 같은 비율로 따라 옮깁니다. 옆 사진과 겹치게 되면 그 사진은 건너뜁니다.
 *   - normalizeFrame: 보드 전체를 한 번에 맞출 때, 사진 크기에 맞춰 보드 안 배치 간격과 프레임 크기도 같은 비율로 늘리거나 줄입니다.
 * 패널의 "검사"는 바꾸지 않고 개수만 세고, "정리"는 실제로 고칩니다.
 */
(function (global) {
  'use strict';
  const C = global.OutfitCore;
  const strip = C.strip;
  const api = C.api;

  const CAPTION_FONT = 'noto_sans';
  const CAPTION_SIZE = 36;
  const TAG_SIZE = 51; // 사진 안 특이사항 표시(medium, 숄더아님, 입자 큰 가죽 등)

  function isGreen(it) {
    if (it.type === 'emoji') return true;
    if (it.type !== 'text') return false;
    const c = it.content || '';
    return /1f7e2/i.test(c) || strip(c) === '🟢';
  }

  // 한 줄 너비 추정 (미로 실제 표시 기준으로 맞춘 값: 한글 ≈ 글자 크기의 0.75배, 영문·숫자·기호 ≈ 0.58배)
  // 추정이 조금 틀려도, 적용한 뒤 실제 높이를 보고 두 줄이면 더 넓힙니다.
  function estimateWidth(s, fs) {
    let w = 0;
    for (const ch of s) w += /[\u1100-\u11ff\u3130-\u318f\uac00-\ud7a3\u4e00-\u9fff]/.test(ch) ? fs * 0.75 : fs * 0.58;
    return Math.ceil(w + fs * 0.8);
  }
  // 제품명은 굵게(<strong>) 써요. 일부만 굵거나 전혀 안 굵으면 고쳐요.
  const isBold = (t) => { const c = t.content || ''; return /<(strong|b)\b/i.test(c) && strip(c.replace(/<(strong|b)\b[^>]*>[\s\S]*?<\/\1>/gi, '')) === ''; };
  const isWrapped = (t) => t.height > ((t.style && t.style.fontSize) || CAPTION_SIZE) * 2;

  const center = (it) => ({ x: it.x, y: it.y });

  // 프레임 안 요소를 제품(사진) 단위로 나눕니다. 좌표는 모두 같은 프레임 기준이라 그대로 비교합니다.
  //  1) 이미 사진과 같은 그룹에 있는 요소는 그 사진 것으로 봅니다. (사람이 묶어 둔 걸 존중)
  //  2) 그룹에 안 들어간 요소만 위치로 판단합니다.
  //     🟢 = 사진 왼쪽 위 / 사진 안쪽 글씨 = 컬러 주의 태그 / 사진 바로 아래 글씨 = 제품명
  async function collectProducts(frame, opts) {
    opts = opts || {};
    const kids = (await getAll(frame.childrenIds)).filter((k) => k.x != null || k.type === 'group');
    const imgs = kids.filter((k) => k.type === 'image');
    const prods = new Map(imgs.map((im) => [im.id, { img: im, caption: null, tags: [], inside: [], greens: [], owned: new Set() }]));
    const medW = median(imgs.map((i) => i.width)) || 500;

    // 1) 기존 그룹 소유권
    const owner = new Map();
    for (const g of kids.filter((k) => k.type === 'group')) {
      const items = await api.groupItems(g);
      const gImgs = items.filter((i) => i.type === 'image');
      if (gImgs.length !== 1) continue; // 사진이 여러 장 묶인 그룹은 판단하지 않음
      for (const i of items) owner.set(i.id, gImgs[0].id);
    }

    const texts = kids.filter((k) => (k.type === 'text' || k.type === 'emoji') && k.x != null);
    const belowCands = new Map();
    const push = (imgId, t, kind) => {
      const p = prods.get(imgId);
      if (!p) return;
      p.owned.add(t.id);
      if (kind === 'green') p.greens.push(t);
      else if (kind === 'below') { if (!belowCands.has(imgId)) belowCands.set(imgId, []); belowCands.get(imgId).push(t); }
      else { p.tags.push(t); if (kind === 'inside') p.inside.push(t); }
    };
    const kindOf = (t, im) => {
      if (isGreen(t)) return 'green';
      if (Math.abs(t.x - im.x) <= im.width * 0.55 && Math.abs(t.y - im.y) <= im.height * 0.55) return 'inside';
      if (t.y > im.y + im.height * 0.45) return 'below';
      return 'other';
    };

    for (const t of texts) {
      const s = strip(t.content);
      if (t.type === 'text' && !s) continue;
      // 착장안에서 ⭐는 제품 묶음에 넣지 않아요(검수가 따로 관리해요). 이전시즌 태그는 묶음에 넣어 사진과 같이 움직여요.
      if (opts.outfit && s.includes('⭐')) continue;
      const own = owner.get(t.id);
      if (own) { const im = prods.get(own) && prods.get(own).img; if (im) push(own, t, kindOf(t, im)); continue; }
      if (t.groupId) continue; // 사진 없는 그룹(메모 묶음 등)에 든 글씨는 건드리지 않음
      if (isGreen(t)) {
        const im = nearest(imgs, t, (im) => Math.abs(t.x - im.x) <= im.width * 0.65 &&
          t.y >= im.y - im.height * 0.75 && t.y <= im.y + im.height * 0.1);
        if (im) push(im.id, t, 'green');
        continue;
      }
      const fs = (t.style && t.style.fontSize) || 0;
      if (fs >= 150 || t.width > medW * 3) continue; // 보드 제목·카테고리·메모
      const inside = nearest(imgs, t, (im) => Math.abs(t.x - im.x) <= im.width * 0.55 && Math.abs(t.y - im.y) <= im.height * 0.55);
      if (inside) { push(inside.id, t, 'inside'); continue; }
      const below = nearest(imgs, t, (im) => Math.abs(t.x - im.x) <= im.width * 0.8 &&
        t.y > im.y + im.height * 0.45 && t.y <= im.y + im.height * 0.95);
      if (below) push(below.id, t, 'below');
    }
    for (const p of prods.values()) {
      const c = (belowCands.get(p.img.id) || []).sort((a, b) => a.y - b.y);
      p.caption = c[0] || null;
      // 캡션 아래에 더 있는 글씨(예: 두 번째 줄 메모)는 태그처럼 같이 묶습니다.
      p.tags.push(...c.slice(1));
    }
    return [...prods.values()];
  }

  function nearest(imgs, t, ok) {
    let best = null, bd = Infinity;
    for (const im of imgs) {
      if (!ok(im)) continue;
      const d = Math.hypot((t.x - im.x) / im.width, (t.y - im.y) / im.height);
      if (d < bd) { bd = d; best = im; }
    }
    return best;
  }
  function median(a) { if (!a.length) return 0; const s = [...a].sort((x, y) => x - y); return s[Math.floor(s.length / 2)]; }

  async function getAll(ids) {
    const out = [];
    for (let k = 0; k < (ids || []).length; k += 500) out.push(...(await api.get({ id: ids.slice(k, k + 500) })));
    return out;
  }

  function members(p) { return [p.img, p.caption, ...p.greens, ...p.tags].filter(Boolean); }

  function captionIssues(p, opts) {
    const t = p.caption;
    if (!t) return ['캡션 없음'];
    const st = t.style || {};
    const name = strip(t.content);
    const out = [];
    if (st.fontFamily !== CAPTION_FONT) out.push('글꼴');
    if (!isBold(t)) out.push('굵게');
    // 착장안에서는 긴 제품명을 한 줄로 두려고 글씨를 36보다 작게 줄일 수 있어요. 그건 문제로 보지 않아요.
    const fs = Math.round(st.fontSize || 0);
    if (fs !== CAPTION_SIZE && !(opts && opts.maxCaptionW && fs < CAPTION_SIZE && fs >= 16)) out.push('글씨 크기');
    if (st.textAlign !== 'center') out.push('정렬');
    if (Math.abs(t.x - p.img.x) > 3) out.push('가운데 위치');
    if (isWrapped(t) && !(opts && opts.maxCaptionW)) out.push('줄바꿈');
    return out;
  }

  // 사진 안 특이사항 표시 중 글씨 크기가 51이 아닌 것 (⭐·이전시즌 표시는 제외)
  const isMarkText = (t) => { const s = strip(t.content); return !s || s.includes('⭐') || s === '이전시즌' || s.replace(/\s/g, '') === '캐리재촬영'; };
  const tagsToFix = (p) => (p.inside || []).filter((t) => t.type === 'text' && !isMarkText(t) && Math.round((t.style && t.style.fontSize) || 0) !== TAG_SIZE);

  // 글씨 크기를 51로 바꾸고, 줄바꿈이 그대로 유지되도록 너비도 같은 비율로 바꿔요. (가운데 위치는 그대로)
  async function formatTags(p) {
    let n = 0;
    for (const t0 of tagsToFix(p)) {
      const t = await api.getById(t0.id);
      const old = (t.style && t.style.fontSize) || TAG_SIZE;
      const k = TAG_SIZE / old;
      t.style.fontSize = TAG_SIZE;
      if (t.width) t.width = Math.round(t.width * k);
      await api.sync(t);
      n++;
    }
    return n > 0;
  }

  // 🟢가 사진 가운데보다 왼쪽에 있으면 오른쪽 위로 옮겨야 함
  const greenNeedsMove = (p) => p.greens.some((g) => g.x < p.img.x - 1);

  async function groupIssue(p) {
    const want = new Set(members(p).map((m) => m.id));
    if (!p.img.groupId) return want.size > 1 ? '그룹 안 됨' : null;
    const g = await api.getById(p.img.groupId);
    const have = new Set((await api.groupItems(g)).map((i) => i.id));
    for (const id of want) if (!have.has(id)) return '그룹에 빠진 요소';
    return null;
  }

  // ---------- 검사 ----------
  async function inspect(frame, opts) {
    opts = opts || {};
    const prods = await collectProducts(frame);
    const r = { frame, total: prods.length, noCaption: [], captionFmt: [], grouping: [], size: [], green: [], prods };
    for (const p of prods) {
      const ci = captionIssues(p);
      const tf = tagsToFix(p).length ? ['특이사항 글씨'] : [];
      if (ci[0] === '캡션 없음') { r.noCaption.push(p); if (tf.length) r.captionFmt.push({ p, issues: tf }); }
      else if (ci.length || tf.length) r.captionFmt.push({ p, issues: [...ci, ...tf] });
      const gi = await groupIssue(p);
      if (gi) r.grouping.push({ p, issue: gi });
      if (needsFit(p.img, opts.box)) r.size.push(p);
      if (greenNeedsMove(p)) r.green.push(p);
    }
    return r;
  }

  // ---------- 정리 ----------
  async function ungroupIfOwn(p) {
    if (!p.img.groupId) return true;
    const g = await api.getById(p.img.groupId).catch(() => null);
    if (!g) return true;
    const items = await api.groupItems(g);
    // 다른 제품 사진까지 묶인 그룹이면 건드리지 않습니다.
    if (items.some((i) => i.type === 'image' && i.id !== p.img.id)) return false;
    await api.ungroup(g);
    return true;
  }

  // 사진이 틀(box: {w, h}) 안에 꼭 맞게 들어가는 배율
  const fitScale = (im, box) => Math.min(box.w / im.width, box.h / im.height);
  const needsFit = (im, box) => box && Math.abs(fitScale(im, box) - 1) > 0.004;

  // 크기를 바꿨을 때 옆 사진(그 사진도 틀에 맞춰 바뀐다고 보고)과 겹치는지 확인
  function wouldOverlap(p, prods, box) {
    const bb = (im) => { const s = fitScale(im, box); return { x: im.x, y: im.y, w: im.width * s / 2, h: im.height * s / 2 }; };
    const a = bb(p.img);
    return prods.some((q) => {
      if (q === p) return false;
      const b = bb(q.img);
      return Math.abs(a.x - b.x) < a.w + b.w - 2 && Math.abs(a.y - b.y) < a.h + b.h - 2;
    });
  }

  async function moveGreens(p) {
    if (!greenNeedsMove(p)) return false;
    const im = await api.getById(p.img.id);
    for (const g0 of p.greens) {
      const g = await api.getById(g0.id);
      if (g.x >= im.x - 1) continue;
      g.x = im.x + (im.x - g.x); // 사진 가운데를 기준으로 좌우 대칭
      await api.sync(g);
    }
    return true;
  }

  async function resize(p, box) {
    const im = await api.getById(p.img.id);
    const s = fitScale(im, box);
    if (Math.abs(s - 1) < 0.004) return false;
    const cx = im.x, cy = im.y;
    im.width = im.width * s;
    await api.sync(im);
    for (const m of [p.caption, ...p.greens, ...p.tags].filter(Boolean)) {
      const it = await api.getById(m.id);
      it.x = cx + (it.x - cx) * s;
      it.y = cy + (it.y - cy) * s;
      await api.sync(it);
    }
    return true;
  }

  async function formatCaption(p, opts) {
    if (!p.caption) return false;
    if (!captionIssues(p, opts).length) return false;
    const im = await api.getById(p.img.id);
    const t = await api.getById(p.caption.id);
    const name = strip(t.content);
    let width = Math.max(t.width, isWrapped(t) || Math.round(t.style.fontSize) !== CAPTION_SIZE ? estimateWidth(name, CAPTION_SIZE) : 0);
    if (!isBold(t)) t.content = '<p><strong>' + name.replace(/&/g, '&amp;').replace(/</g, '&lt;') + '</strong></p>';
    t.style.fontFamily = CAPTION_FONT;
    t.style.fontSize = CAPTION_SIZE;
    t.style.textAlign = 'center';
    // 착장안에서는 칸 밖으로 넘치지 않게 칸 너비까지만 넓히고, 긴 이름은 두 줄로 둬요.
    if (opts && opts.maxCaptionW) width = Math.min(width, opts.maxCaptionW);
    t.width = width;
    t.x = im.x;
    await api.sync(t);
    // 그래도 두 줄이면 넓혀서 다시 시도
    for (let k = 0; k < (opts && opts.maxCaptionW ? 0 : 3); k++) {
      const chk = await api.getById(t.id);
      if (chk.height <= CAPTION_SIZE * 2) break;
      width = Math.round(width * 1.3);
      chk.width = width;
      chk.x = im.x;
      await api.sync(chk);
    }
    return true;
  }

  // 착장안: 제품명을 사진 바로 아래(30 간격)에 붙여요. 사진 크기를 바꾸면 제품명이 멀리 밀려날 수 있어서요.
  async function placeCaption(p) {
    if (!p.caption) return false;
    const im = await api.getById(p.img.id);
    const t = await api.getById(p.caption.id);
    const wantY = im.y + im.height / 2 + 30 + t.height / 2;
    if (Math.abs(t.y - wantY) < 3 && Math.abs(t.x - im.x) < 3) return false;
    t.y = wantY;
    t.x = im.x;
    await api.sync(t);
    return true;
  }

  async function regroup(p) {
    const ids = members(p).map((m) => m.id);
    if (ids.length < 2) return false;
    // 다른 제품 그룹에 들어가 있는 요소는 빼고 묶습니다.
    const free = (await getAll(ids)).filter((i) => !i.groupId);
    if (free.length < 2) return false;
    await api.group(free);
    return true;
  }

  async function tidyProduct(p, opts, prods) {
    const needCap = captionIssues(p, opts).filter((x) => x !== '캡션 없음').length > 0;
    let needSize = needsFit(p.img, opts.box);
    let sizeSkipped = false;
    // 착장안은 칸 격자가 있어서 맞춘 뒤 칸 가운데로 옮기므로, 옆 사진과 겹치는지는 보지 않아요.
    if (needSize && !opts.outfit && wouldOverlap(p, prods, opts.box)) { needSize = false; sizeSkipped = true; }
    const needGreen = greenNeedsMove(p);
    const needTag = tagsToFix(p).length > 0;
    const gi = await groupIssue(p);
    const needPlace = opts.outfit && p.caption && Math.abs(p.caption.y - (p.img.y + p.img.height / 2 + 30 + p.caption.height / 2)) >= 3;
    if (!needCap && !needSize && !needGreen && !gi && !needPlace && !needTag) return sizeSkipped ? { done: [], sizeSkipped } : null;
    if (!(await ungroupIfOwn(p))) return { skipped: '다른 제품과 한 그룹' };
    const done = [];
    if (needSize && (await resize(p, opts.box))) done.push('크기');
    if (needGreen && (await moveGreens(p))) done.push('🟢');
    if (needTag && (await formatTags(p))) done.push('특이사항 글씨');
    if (needCap && (await formatCaption(p, opts))) done.push('캡션');
    if (opts.outfit && (await placeCaption(p))) done.push('캡션 위치');
    if (await regroup(p)) done.push('그룹');
    return { done, sizeSkipped };
  }

  async function tidy(frame, opts, onProgress) {
    opts = opts || {};
    const prods = await collectProducts(frame, opts);
    const targets = opts.onlyIds ? prods.filter((p) => members(p).some((m) => opts.onlyIds.has(m.id))) : prods;
    const out = { total: targets.length, changed: 0, skipped: [], noCaption: [], sizeSkipped: [], box: opts.box || null };
    let k = 0;
    for (const p of targets) {
      k++;
      if (!p.caption) out.noCaption.push(p);
      try {
        const r = await tidyProduct(p, opts, prods);
        if (r && r.skipped) out.skipped.push({ p, why: r.skipped });
        else if (r) {
          if (r.done.length) out.changed++;
          if (r.sizeSkipped) out.sizeSkipped.push(p);
        }
      } catch (e) {
        out.skipped.push({ p, why: e.message || String(e) });
      }
      if (onProgress) onProgress(k, targets.length);
    }
    return out;
  }

  // ---------- 보드 전체 규격 맞추기 ----------
  // 1) 그룹을 잠시 풀고  2) 보드 안 모든 요소의 위치와 사진 크기를 같은 비율(s)로 바꾸고, 프레임도 왼쪽 위 기준으로 s배
  // 3) 제품마다 정리(틀 맞추기·캡션·🟢·그룹)  4) 제품이 아닌 그룹(메모 묶음 등)은 원래대로 다시 묶기
  // s = 틀 높이 / 이 보드 사진 높이 중간값 → 사진이 커지는 만큼 간격도 넓어져서 겹치지 않아요.
  async function normalizeFrame(frame, box, onProgress) {
    const kids0 = await getAll(frame.childrenIds);
    const imgs0 = kids0.filter((k) => k.type === 'image' && k.x != null);
    if (!imgs0.length) return { scale: 1, moved: 0 };
    const s = box.h / median(imgs0.map((i) => i.height));

    // 그룹 기록 후 풀기
    const groups = kids0.filter((k) => k.type === 'group');
    const nonProductGroups = [];
    let k = 0;
    for (const g of groups) {
      const items = await api.groupItems(g);
      if (items.filter((i) => i.type === 'image').length !== 1) nonProductGroups.push(items.map((i) => i.id));
      await api.ungroup(g);
      if (onProgress) onProgress('그룹 풀기', ++k, groups.length);
    }

    let moved = 0;
    if (Math.abs(s - 1) > 0.004) {
      // 프레임 키우기(왼쪽 위 고정). 키울 때는 프레임 먼저, 줄일 때는 요소 먼저 옮깁니다.
      const f = await api.getById(frame.id);
      const left = f.x - f.width / 2, top = f.y - f.height / 2;
      // 왼쪽 위 모서리를 고정한 채 크기를 바꿉니다. 실패하면(안의 요소가 밖으로 나가게 되면) false.
      const trySize = async (w, h) => {
        try {
          const ff = await api.getById(frame.id);
          ff.width = w; ff.height = h; ff.x = left + w / 2; ff.y = top + h / 2;
          await api.sync(ff); return true;
        } catch (e) { if (/rate|limit/i.test(e.message || '')) throw e; return false; }
      };
      const resizeFrame = async () => {
        const tw = f.width * s, th = f.height * s;
        if (s >= 1 || await trySize(tw, th)) { if (s >= 1) await trySize(tw, th); return; }
        // 글씨가 줄바꿈된 긴 메모 등은 실제 높이를 알 수 없어서, 줄일 수 있는 데까지만 줄입니다(이분 탐색).
        const cur = await api.getById(frame.id);
        let lo = tw, hi = cur.width;
        while (hi - lo > 40) { const m = (lo + hi) / 2; if (await trySize(m, cur.height)) hi = m; else lo = m; }
        const w = hi; lo = th; hi = cur.height;
        while (hi - lo > 40) { const m = (lo + hi) / 2; if (await trySize(w, m)) hi = m; else lo = m; }
      };
      if (s > 1) await resizeFrame();
      const kids = (await getAll(frame.childrenIds)).filter((it) => it.x != null && it.type !== 'group');
      k = 0;
      for (const it of kids) {
        it.x = it.x * s; it.y = it.y * s;
        if (it.type === 'image') it.width = it.width * s;
        else if (it.type === 'shape' || it.type === 'frame') { it.width = it.width * s; it.height = it.height * s; }
        try { await api.sync(it); moved++; } catch (e) { /* 잠긴 요소 등은 건너뜀 */ }
        if (onProgress) onProgress('배치 맞추기', ++k, kids.length);
      }
      if (s < 1) await resizeFrame();
    }

    // 제품 정리 (틀 맞추기 + 캡션 + 🟢 + 그룹)
    const fr = await api.getById(frame.id);
    const res = await tidy(fr, { box }, (d, t) => onProgress && onProgress('제품 정리', d, t));

    // 제품이 아닌 그룹 복원
    for (const ids of nonProductGroups) {
      const items = (await getAll(ids)).filter((i) => !i.groupId);
      if (items.length > 1) { try { await api.group(items); } catch (e) { /* 무시 */ } }
    }
    return { scale: s, moved, tidy: res };
  }

  // 커진 프레임 때문에 다른 프레임과 겹치면, 겹친 프레임을 오른쪽이나 아래로 밀어냅니다. (연쇄적으로)
  // grown: 크기가 바뀐 프레임 ID 목록. gap: 프레임 사이 최소 간격.
  async function resolveFrameOverlaps(grown, gap, onLog) {
    gap = gap || 300;
    const all = (await api.get({ type: 'frame' })).map((f) => ({ f, l: f.x - f.width / 2, t: f.y - f.height / 2, r: f.x + f.width / 2, b: f.y + f.height / 2 }));
    const byId = new Map(all.map((o) => [o.f.id, o]));
    const queue = [...grown];
    const shifted = new Map();
    let guard = 0;
    while (queue.length && guard++ < 500) {
      const a = byId.get(queue.shift());
      if (!a) continue;
      for (const b of all) {
        if (b === a) continue;
        const ov = a.l < b.r + gap && b.l < a.r + gap && a.t < b.b + gap && b.t < a.b + gap;
        if (!ov) continue;
        // 원래 오른쪽에 있던 프레임은 오른쪽으로, 아래에 있던 프레임은 아래로
        const dx = a.r + gap - b.l, dy = a.b + gap - b.t;
        const rightSide = b.l >= a.l + (a.r - a.l) * 0.5;
        const below = b.t >= a.t + (a.b - a.t) * 0.5;
        let mx = 0, my = 0;
        if (rightSide && (!below || dx <= dy)) mx = dx; else if (below) my = dy; else continue;
        b.l += mx; b.r += mx; b.t += my; b.b += my;
        shifted.set(b.f.id, { dx: (shifted.get(b.f.id) || { dx: 0 }).dx + mx, dy: (shifted.get(b.f.id) || { dy: 0 }).dy + my });
        queue.push(b.f.id);
      }
    }
    for (const [id, d] of shifted) {
      const f = await api.getById(id);
      f.x += d.dx; f.y += d.dy;
      await api.sync(f);
      if (onLog) onLog(id, d);
    }
    return shifted;
  }

  global.OutfitTidy = { collectProducts, inspect, tidy, normalizeFrame, resolveFrameOverlaps, estimateWidth, median, members, captionIssues, CAPTION_SIZE, DEFAULT_BOX: { w: 540, h: 640 } };
})(window);
