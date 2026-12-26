/*
 * 착장안 별표 도우미 - 백그라운드(headless)
 * 앱을 설치한 사람이 보드를 열어 두면 계속 실행됩니다.
 * 착장안 프레임에 사진이 새로 들어오면, 그 착장안의 시즌을 기준으로:
 *   - 사진(+캡션 그룹)을 놓은 칸의 정가운데로 옮깁니다.
 *   - 제품명이 없으면 출처 보드의 원본 제품명을 사진 아래에 달고 사진과 묶습니다.
 *   - 같은 시즌 의류·ACC / 캐리재촬영 제품: 착장 순서상 첫 번째 사진에 별표가 없으면 별표를 답니다.
 *   - 이전 시즌 의류(및 항상 이전시즌 보드) 제품: 이전시즌 태그를 답니다.
 *   - 이전 시즌 ACC, 태그 제외 보드 제품: 아무것도 달지 않습니다.
 *   - 중복 별표, 출처를 못 찾은 사진, 다음 시즌 제품은 알림으로 알려 줍니다.
 * 시즌 의류·ACC 보드에 제품(사진·캡션·🟢·태그)을 추가하거나 캡션을 고치면, 잠시 뒤 그 제품을 정리합니다.
 *   (캡션 Noto Sans 36·가운데·한 줄, 🟢 오른쪽 위, 사진+캡션+🟢+태그 그룹, 사진 틀 맞추기)
 * 여러 사람이 동시에 보드를 열어도 겹치지 않도록, 각자 자기가 넣은 사진만 처리합니다.
 */
(function () {
  'use strict';
  const C = window.OutfitCore;
  window.__oshDebug = false; // true로 바꾸면 진단 알림을 띄워요

  let index = null;
  let indexing = null;
  let pending = [];
  let timer = null;
  let busy = false;
  let me = null;
  const handledAt = new Map(); // 사진 id -> 앱이 마지막으로 처리한 시각

  function dbg(msg) {
    try {
      const a = JSON.parse(localStorage.getItem('osh-debug') || '[]');
      a.push(new Date().toTimeString().slice(0, 8) + ' ' + msg);
      localStorage.setItem('osh-debug', JSON.stringify(a.slice(-25)));
    } catch (e) { /* 무시 */ }
  }
  window.__oshDbg = dbg;
  window.addEventListener('error', (e) => dbg('ERR ' + e.message));
  window.addEventListener('unhandledrejection', (e) => dbg('REJ ' + (e.reason && e.reason.message || e.reason)));
  function notify(msg, isError) {
    if (window.__oshDebug) dbg('notify: ' + msg);
    try {
      (isError ? miro.board.notifications.showError : miro.board.notifications.showInfo)(msg.slice(0, 80));
    } catch (e) { console.log('[별표 도우미]', msg); }
  }

  async function ensureIndex(cfg) {
    if (index) return index;
    if (!indexing) {
      indexing = C.buildIndex(cfg).then((idx) => { index = idx; indexing = null; return idx; })
        .catch((e) => { indexing = null; throw e; });
    }
    return indexing;
  }

  // 보드를 열자마자(또는 시즌 보드가 바뀐 뒤) 제품 목록을 미리 만들어 둬요.
  // 그래야 착장안에 처음 넣은 제품에도 ⭐·이전시즌 태그가 바로 달려요.
  let prebuildTimer = null;
  function prebuildSoon(delay) {
    clearTimeout(prebuildTimer);
    prebuildTimer = setTimeout(async () => {
      try {
        const cfg = await C.getConfig();
        if (Object.values(cfg.frames).some((f) => f.kind === 'outfit')) await ensureIndex(cfg);
      } catch (e) { console.error(e); }
    }, delay);
  }

  // 내 사용자 id. 앱 권한에 identity:read가 없으면 알 수 없어서, 이 화면에서 일어난 변경만 처리해요.
  async function whoAmI() {
    try { return await miro.board.getUserInfo(); } catch (e) { dbg('getUserInfo 불가 → 이 화면의 변경만 처리'); return { id: null }; }
  }
  const isMine = (it) => !me.id || it.createdBy === me.id || it.modifiedBy === me.id;

  // 착장안에 넣은 제품을 시즌 보드와 같은 규격으로 맞춰요: 사진 틀(기본 540×640), 제품명 Noto Sans 36 가운데 정렬, 🟢 오른쪽 위, 한 그룹.
  // 제품명은 칸 밖으로 넘치지 않게 칸 너비까지만 넓히고, 긴 이름은 두 줄로 둬요.
  async function fitOutfit(cfg, imgs) {
    if (!window.OutfitTidy) return 0;
    const byFrame = new Map();
    for (const im of imgs) {
      if (!byFrame.has(im.parentId)) byFrame.set(im.parentId, new Set());
      byFrame.get(im.parentId).add(im.id);
    }
    let changed = 0;
    for (const [fid, set] of byFrame) {
      try {
        const f = await C.api.getById(fid);
        const r = await window.OutfitTidy.tidy(f, { onlyIds: set, box: cfg.productBox, outfit: true, maxCaptionW: Math.round((cfg.colWidth || 635) * 0.96) });
        changed += r.changed;
      } catch (e) { console.error(e); }
      set.forEach((id) => handledAt.set(id, Date.now()));
    }
    return changed;
  }

  async function handleSeason(cfg, season, imgs) {
    if (!season) {
      notify('이 착장안 프레임에 시즌이 지정되지 않았어요. 패널에서 시즌을 지정해 주세요.', true);
      return;
    }
    // 붙여 넣은 제품의 사진·제품명 크기를 규격에 맞추고, 칸 가운데로 옮긴 뒤 표시를 답니다.
    let snapped = 0, sized = 0;
    const snapAll = async () => {
      if (!cfg.snapToCell) return;
      for (const img of imgs) {
        try { if (await C.snapToCell(await C.api.getById(img.id), cfg)) snapped++; } catch (e) { console.error(e); }
        handledAt.set(img.id, Date.now());
      }
    };
    // 사진과 제품명이 따로 떨어져 있어도 한 제품으로 알아보도록, 규격 맞춤(묶기 포함)을 먼저 하고 칸 가운데로 옮겨요.
    sized = await fitOutfit(cfg, imgs);
    await snapAll();
    imgs.forEach((i) => handledAt.set(i.id, Date.now()));
    if (!index) notify('시즌 보드 제품 목록을 만드는 중이에요. 잠시 뒤(최대 1~2분) 별표·태그가 달려요.');
    const idx = await ensureIndex(cfg);
    imgs.forEach((i) => handledAt.set(i.id, Date.now()));
    const res = await C.audit(cfg, idx, season);
    const newIds = new Set(imgs.map((i) => i.id));
    const newOs = res.scan.images.filter((o) => newIds.has(o.item.id));
    const fps = new Set(newOs.map((o) => o.fp));

    let caps = 0, stars = 0, tags = 0;
    for (const o of res.missingCaption) {
      if (newIds.has(o.item.id) && (await C.addCaption(o))) caps++;
    }
    for (const o of res.missingStar) {
      if (fps.has(o.fp)) { await C.addStar(o); stars++; }
    }
    for (const o of res.missingTag) {
      if (newIds.has(o.item.id)) {
        await C.addPrevTag(o); tags++;
        // 태그가 사진 위에 붙으면서 묶음이 커졌으니 칸 가운데로 다시 맞춰요.
        if (cfg.snapToCell) { try { await C.snapToCell(await C.api.getById(o.item.id), cfg); } catch (e) { console.error(e); } }
        handledAt.set(o.item.id, Date.now());
      }
    }

    const parts = [];
    if (sized) parts.push('크기 맞춤 ' + sized + '개');
    if (snapped) parts.push('칸 맞춤 ' + snapped + '개');
    if (caps) parts.push('제품명 ' + caps + '개');
    if (stars) parts.push('별표 ' + stars + '개');
    if (tags) parts.push('이전시즌 태그 ' + tags + '개');
    imgs.forEach((i) => handledAt.set(i.id, Date.now()));
    if (parts.length) notify('[' + season + '] ' + parts.join(', ') + '를 처리했어요.');

    const dups = res.duplicateStars.filter((d) => fps.has(d.first.fp));
    if (dups.length) {
      const names = [];
      for (const d of dups.slice(0, 2)) names.push((await C.nameOf(d.entry.sourceId)) || '이름 없는 제품');
      notify('중복 별표: ' + names.join(', ') + (dups.length > 2 ? ' 외 ' + (dups.length - 2) + '개' : '') + ' (패널에서 확인)', true);
    }
    const unknown = newOs.filter((o) => !o.entry);
    if (unknown.length && cfg.notifyUnknown) notify('출처 보드에서 찾지 못한 사진 ' + unknown.length + '장이 있어요. (패널에서 확인)', true);
    const future = newOs.filter((o) => o.entry && o.entry.role === 'future');
    if (future.length) notify(season + '보다 나중 시즌 제품 ' + future.length + '장이 들어갔어요. 확인해 주세요.', true);

    // 실물 복제 탭: 방금 착장에 쓴 제품을 회색 처리해요.
    try {
      const r = await C.syncCopies(idx, fps, false);
      if (r.added) notify('실물 복제 탭에서 ' + r.added + '개를 "착장 사용"으로 표시했어요.');
    } catch (e) { console.error(e); }

    // 구글 시트 '컨텐츠 파트' 탭: 착장에 쓴 제품을 회색 처리해요.
    queueSheet(season, res.scan.images, false);

    // 아더컬러·같이 쓴 제품: 방금 넣은 제품 하나만 패널 2번에 보여 줘요. (이전 제품은 지워요)
    try {
      const o = newOs.filter((x) => x.entry).slice(-1)[0];
      const sg = o ? await C.suggestFor(o, idx, res, cfg) : null;
      if (sg) {
        localStorage.setItem('osh-suggest', JSON.stringify([sg]));
        const unusedN = sg.others.filter((q) => !q.used).length;
        const bits = [];
        if (sg.outfits.length > 1) bits.push('이 제품을 쓴 착장 ' + sg.outfits.length + '개');
        if (unusedN) bits.push('아직 안 쓴 다른 컬러 ' + unusedN + '개');
        if (bits.length) notify(sg.name + ': ' + bits.join(' · ') + ' (패널 2번에서 보기)');
      }
    } catch (e) { console.error(e); }
  }

  // ---------- 보드 이름 기준 자동 반영 (검수 없이) ----------
  // 보드를 열 때와 프레임 제목이 바뀔 때, 착장안 전체를 그 보드의 시즌 기준으로 맞춰요:
  // 빠진 ⭐·이전시즌 태그·제품명을 달고, 시즌이 바뀌어 더는 ⭐ 대상이 아닌 제품의 ⭐는 떼요.
  // 여러 사람이 동시에 보드를 열어도 겹치지 않게, 보드에 마지막 실행 시각을 남겨 3분 안에는 다시 하지 않아요.
  let autoTimer = null, autoBusy = false;
  function autoApplySoon(delay, force) {
    clearTimeout(autoTimer);
    autoTimer = setTimeout(() => autoApply(force), delay);
  }
  function sigOf(cfg) {
    return Object.entries(cfg.frames).filter(([, v]) => v.kind !== 'outfit').map(([id, v]) => id + v.kind + (v.season || '')).sort().join('|') + '#' +
      Object.entries(cfg.frames).filter(([, v]) => v.kind === 'outfit').map(([id, v]) => id + (v.season || '')).sort().join('|');
  }
  let lastSig = null;
  async function autoApply(force) {
    if (autoBusy || busy) { autoApplySoon(5000, force); return; }
    autoBusy = true;
    try {
      const cfg = await C.getConfig();
      const sig = sigOf(cfg);
      const changed = lastSig !== null && sig !== lastSig;
      lastSig = sig;
      if (!force && !changed && Date.now() - (cfg.lastAutoApply || 0) < 30 * 60000) return;
      if (!force && Date.now() - (cfg.lastAutoApply || 0) < 3 * 60000 && !changed) return; // 다른 사람이 방금 했어요
      const seasons = C.outfitSeasons(cfg);
      if (!seasons.length) return;
      cfg.lastAutoApply = Date.now();
      await C.saveConfig(cfg);
      // 라인시트에서 바뀐 제품명·컬러명을 먼저 반영해요. (컨텐츠 파트 탭 → 미로 제품명)
      if (cfg.sheetApi) {
        try {
          const sy = await C.sheetSync(cfg);
          if (sy && sy.renames && sy.renames.length) {
            const n = await C.applyRenames(sy.renames, cfg);
            cfg.lastRenameAt = sy.now || Date.now();
            await C.saveConfig(cfg);
            index = null;
            if (n) notify('라인시트에서 바뀐 제품명 ' + sy.renames.length + '개를 보드에 반영했어요. (글씨 ' + n + '개)');
          }
          if (sy && sy.mismatch) notify('라인시트와 컨텐츠 파트 탭의 제품 구성이 달라요. 컨텐츠 파트 탭을 다시 복사해 주세요.', true);
        } catch (e) { console.error(e); dbg('라인시트 동기화 오류: ' + (e && e.message)); }
      }
      const idx = await ensureIndex(cfg);
      let tags = 0, stars = 0, caps = 0, removed = 0, untag = 0;
      for (const season of seasons) {
        const res = await C.audit(cfg, idx, season);
        for (const w of res.wrongStars) for (const m of w.marks) { try { await C.api.remove(m.item); removed++; } catch (e) { /* 이미 없음 */ } }
        for (const w of res.wrongTags) for (const t of w.tags) { if (await C.removePrevTag(t.item)) untag++; }
        for (const o of res.missingTag) { await C.addPrevTag(o); tags++; if (cfg.snapToCell) { try { await C.snapToCell(await C.api.getById(o.item.id), cfg); } catch (e) { /* 무시 */ } } }
        for (const o of res.missingStar) { await C.addStar(o); stars++; }
        for (const o of res.missingCaption) { if (await C.addCaption(o)) caps++; }
        res.scan.images.forEach((o) => handledAt.set(o.item.id, Date.now()));
        queueSheet(season, res.scan.images, true);
      }
      const parts = [];
      if (tags) parts.push('이전시즌 태그 ' + tags + '개');
      if (stars) parts.push('별표 ' + stars + '개');
      if (caps) parts.push('제품명 ' + caps + '개');
      if (removed) parts.push('시즌이 지난 제품의 별표 ' + removed + '개 정리');
      if (untag) parts.push('이번 시즌 제품의 이전시즌 태그 ' + untag + '개 떼기');
      if (parts.length) notify('보드 이름(' + seasons.join(', ') + ') 기준으로 맞췄어요: ' + parts.join(', '));
      else if (force) notify('보드 이름(' + seasons.join(', ') + ') 기준으로 확인했어요. 고칠 것이 없어요.');
    } catch (e) { console.error(e); dbg('autoApply 오류: ' + (e && e.message)); } finally { autoBusy = false; }
  }

  // ---------- 구글 시트 '컨텐츠 파트' 탭 회색 처리 ----------
  // 시즌별로 착장에 쓴 사진을 모아 두었다가 10초 뒤 한 번에 보내요.
  // 모든 착장안 시즌을 다 훑은 뒤(보드를 열 때)에만 '착장에서 뺀 제품의 회색 걷기'까지 해요.
  const sheetUsed = new Map();
  let sheetTimer = null, sheetFull = false;
  function queueSheet(season, images, full) {
    sheetUsed.set(season, images);
    if (full) sheetFull = true;
    clearTimeout(sheetTimer);
    sheetTimer = setTimeout(processSheet, 10000);
  }
  async function processSheet() {
    try {
      const cfg = await C.getConfig();
      if (!cfg.sheetApi) return;
      const seasons = C.outfitSeasons(cfg);
      const full = sheetFull && seasons.every((s) => sheetUsed.has(s));
      sheetFull = false;
      const images = [];
      for (const s of seasons) images.push(...(sheetUsed.get(s) || []));
      const r = await C.sheetMarkUsed(cfg, await ensureIndex(cfg), images, full);
      if (r && (r.grayed || r.restored)) notify('라인시트 컨텐츠 파트 탭: 회색 처리 ' + (r.grayed || 0) + '개' + (r.restored ? ' · 회색 걷기 ' + r.restored + '개' : ''));
    } catch (e) { console.error(e); dbg('시트 회색 처리 오류: ' + (e && e.message)); }
  }

  // ---------- 라인시트 순서로 정렬 ----------
  const sortPending = new Set();
  let sortTimer = null;
  function queueSort(frameId) {
    sortPending.add(frameId);
    clearTimeout(sortTimer);
    sortTimer = setTimeout(processSort, 12000); // 자동 정리(8초)가 끝난 뒤에 해요
  }
  async function processSort() {
    if (busy || tidyBusy) { sortTimer = setTimeout(processSort, 4000); return; }
    const ids = [...sortPending];
    sortPending.clear();
    try {
      const cfg = await C.getConfig();
      for (const fid of ids) {
        const fc = cfg.frames[fid];
        if (!fc || !fc.season) continue;
        const sheet = await C.lineSheetFor(cfg, fc.season);
        if (!sheet) continue;
        const r = await C.sortByLineSheet(await C.api.getById(fid), sheet, cfg);
        if (r.moved) notify(fc.season + ' 보드를 라인시트 순서로 정렬했어요. (' + r.matched + '개 일치' + (r.unmatched ? ', 라인시트에 없는 제품 ' + r.unmatched + '개는 뒤로' : '') + ')');
      }
    } catch (e) { console.error(e); dbg('sort 오류: ' + (e && e.message)); }
  }

  // ---------- 제품명만 쓰면 사진 끌어오기 ----------
  // 착장안에 제품명(예: 브리즈울롤넥탑_red)을 정확히 쓰면, 그 제품 사진을 글씨 위에 넣어요.
  const namePending = new Set();
  const nameDone = new Set();
  let nameTimer = null;
  function queueName(ids) {
    ids.forEach((id) => { if (!nameDone.has(id)) namePending.add(id); });
    clearTimeout(nameTimer);
    nameTimer = setTimeout(processName, 2500); // 다 쓸 때까지 잠깐 기다려요
  }
  async function processName() {
    if (busy) { nameTimer = setTimeout(processName, 1500); return; }
    const ids = [...namePending];
    namePending.clear();
    if (!ids.length) return;
    try {
      me = me || (await whoAmI());
      const cfg = await C.getConfig();
      const texts = (await C.api.get({ id: ids })).filter((t) => t.type === 'text' && isMine(t) &&
        cfg.frames[t.parentId] && cfg.frames[t.parentId].kind === 'outfit' && C.strip(t.content).includes('_'));
      if (!texts.length) return;
      const idx = await ensureIndex(cfg);
      for (const t of texts) {
        // 이미 사진 아래에 달린 제품명이면 건너뛰어요.
        const frame = await C.api.getById(t.parentId);
        const sibs = (await C.api.get({ id: frame.childrenIds })).filter((k) => k.type === 'image' && k.x != null);
        const above = sibs.some((im) => Math.abs(im.x - t.x) < im.width * 0.6 && t.y - (im.y + im.height / 2) > -20 && t.y - (im.y + im.height / 2) < 250);
        if (above) { nameDone.add(t.id); continue; }
        const r = await C.placeFromName(t, idx);
        if (r) nameDone.add(t.id); // 못 찾으면 고쳐 쓸 때 다시 찾아요
        if (r) notify('"' + r.name + '" 사진을 넣었어요.');
        else notify('"' + C.strip(t.content) + '"와 같은 제품명을 시즌 보드에서 찾지 못했어요.', true);
      }
    } catch (e) { console.error(e); dbg('processName 오류: ' + (e && e.message)); }
  }

  async function processPending() {
    if (busy) { timer = setTimeout(processPending, 800); return; }
    const batch = pending.splice(0);
    if (!batch.length) return;
    busy = true;
    try {
      me = me || (await whoAmI());
      const cfg = await C.getConfig();
      const fcOf = (id) => cfg.frames[id];

      // 그룹째 붙여 넣거나 옮기면 이벤트에 그룹만 들어올 수 있어서, 그룹 안의 사진까지 꺼내 봅니다.
      const ids = [...new Set(batch.map((i) => i.id))];
      const fresh = [];
      for (const it of await C.api.get({ id: ids })) {
        if (it.type === 'group') fresh.push(...(await C.api.groupItems(it)));
        else fresh.push(it);
      }
      const now = Date.now();
      const seen = new Set();
      const mine = fresh.filter((i) => {
        if (i.type !== 'image' || seen.has(i.id)) return false;
        seen.add(i.id);
        if (!isMine(i)) return false;
        // 앱이 방금 옮긴 사진은 다시 처리하지 않아요.
        return !(handledAt.get(i.id) > now - 6000);
      });
      if (window.__oshDebug) notify('[디버그] 사진 ' + fresh.filter((i) => i.type === 'image').length + '장 중 처리 대상 ' + mine.length + '장, 부모 ' + mine.map((i) => (cfg.frames[i.parentId] || {}).kind).join(','));
      if (!mine.length) return;

      // 출처 보드에 새 사진이 추가되면 목록을 다시 만듭니다.
      if (mine.some((i) => fcOf(i.parentId) && fcOf(i.parentId).kind !== 'outfit')) { index = null; prebuildSoon(15000); }

      const bySeason = new Map();
      let inTable = 0;
      for (const img of mine) {
        const fc = fcOf(img.parentId);
        if (fc && fc.kind === 'outfit') {
          const key = fc.season || '';
          if (!bySeason.has(key)) bySeason.set(key, []);
          bySeason.get(key).push(img);
          continue;
        }
        if (img.parentId) {
          const p = await C.api.getById(img.parentId).catch(() => null);
          if (p && p.type === 'table') inTable++;
        }
      }
      if (inTable) notify('표 칸 안에 들어간 사진 ' + inTable + '장은 자동 표시를 못 해요. 흰 보드 위에 올려 주세요.', true);
      for (const [season, imgs] of bySeason) await handleSeason(cfg, season, imgs);
    } catch (e) {
      console.error(e);
      dbg('processPending 오류: ' + (e && e.stack ? e.stack.slice(0, 200) : e));
      notify('별표 도우미 오류: ' + (e && e.message ? e.message : e), true);
    } finally {
      busy = false;
    }
  }

  // ---------- 시즌 보드 자동 정리 ----------
  let tidyPending = new Set();
  let tidyTimer = null;
  let tidyBusy = false;
  function queueTidy(ids, delay) {
    ids.forEach((id) => tidyPending.add(id));
    clearTimeout(tidyTimer);
    // 캡션을 다 입력할 시간을 주기 위해 조금 기다렸다가 정리합니다.
    tidyTimer = setTimeout(processTidy, delay);
  }
  async function processTidy() {
    if (tidyBusy || busy) { tidyTimer = setTimeout(processTidy, 2000); return; }
    const ids = [...tidyPending];
    tidyPending = new Set();
    if (!ids.length) return;
    tidyBusy = true;
    try {
      const cfg = await C.getConfig();
      if (!cfg.autoTidy) return;
      me = me || (await whoAmI());
      const items = await C.api.get({ id: ids });
      const byFrame = new Map();
      for (const it of items) {
        if (!isMine(it)) continue;
        const fc = cfg.frames[it.parentId];
        // NEW 시즌 의류·ACC뿐 아니라 기존 ACC·캐리재촬영·이전시즌 의류 보드도 같은 규격으로 정리해요.
        if (!fc || !['clothes', 'acc', 'exclude', 'carry', 'prev'].includes(fc.kind)) continue;
        if (!byFrame.has(it.parentId)) byFrame.set(it.parentId, new Set());
        byFrame.get(it.parentId).add(it.id);
      }
      let changed = 0;
      for (const [fid, set] of byFrame) {
        const f = await C.api.getById(fid);
        const r = await window.OutfitTidy.tidy(f, { onlyIds: set, box: cfg.productBox });
        changed += r.changed;
        const fc = cfg.frames[fid];
        if (fc && (fc.kind === 'clothes' || fc.kind === 'acc') && fc.season) queueSort(fid);
      }
      if (changed) notify('시즌 보드 제품 ' + changed + '개를 정리했어요. (캡션·그룹)');
    } catch (e) {
      console.error(e);
    } finally {
      tidyBusy = false;
    }
  }

  async function init() {
    if (window.__oshDebug) { dbg('init ' + location.pathname + ' core=' + !!window.OutfitCore); setTimeout(() => notify('[디버그] 백그라운드 시작'), 3000); }
    miro.board.ui.on('icon:click', async () => {
      await miro.board.ui.openPanel({ url: 'panel.html?t=' + Date.now() });
    });
    const queueOutfit = (items) => {
      if (window.__oshDebug) notify('[디버그] 이벤트 ' + (items || []).map((i) => i.type).join(','));
      const cand = (items || []).filter((i) => i.type === 'image' || i.type === 'group');
      if (!cand.length) return;
      pending.push(...cand);
      clearTimeout(timer);
      // 붙여넣기는 사진과 캡션이 연달아 만들어지므로 잠깐 모았다가 처리합니다.
      timer = setTimeout(processPending, 1500);
    };
    miro.board.ui.on('items:create', (ev) => {
      const created = (ev.items || []).filter((i) => i.type === 'image' || i.type === 'text');
      if (created.length) queueTidy(created.map((i) => i.id), 8000);
      const ts = (ev.items || []).filter((i) => i.type === 'text');
      if (ts.length) queueName(ts.map((i) => i.id));
      queueOutfit(ev.items);
    });
    // 제품을 끌어다 착장안으로 옮겼을 때(새로 만든 게 아니라 이동)도 처리하고,
    // 캡션 글씨를 고치거나 제품을 옮겼을 때 시즌 보드도 정리합니다. (미로의 실험 기능이라 없으면 건너뜀)
    try {
      miro.board.ui.on('experimental:items:update', (ev) => {
        if ((ev.items || []).some((i) => i.type === 'frame')) { C.resetTitles(); autoApplySoon(5000, false); }
        const changed = (ev.items || []).filter((i) => i.type === 'text' || i.type === 'image');
        if (changed.length) queueTidy(changed.map((i) => i.id), 8000);
        const ts = (ev.items || []).filter((i) => i.type === 'text');
        if (ts.length) queueName(ts.map((i) => i.id));
        queueOutfit(ev.items);
      });
    } catch (e) { /* 지원하지 않음 */ }
    // 다른 사람이(또는 다른 창에서) 프레임 제목을 바꾼 것도 1분 안에 알아채서 반영해요.
    setInterval(() => { if (!autoBusy && !busy) { C.resetTitles(); autoApply(false); } }, 60000);
    // 패널에서 설정을 바꾸면 목록을 새로 만들도록 신호를 받습니다.
    try {
      const ch = new BroadcastChannel('outfit-star-helper');
      ch.onmessage = (m) => {
        if (m.data === 'config-changed') { index = null; prebuildSoon(3000); autoApplySoon(8000, false); }
        if (m.data === 'force-apply') { C.resetTitles(); autoApplySoon(500, true); }
      };
    } catch (e) { /* 지원하지 않는 브라우저 */ }
  }

  init();
  prebuildSoon(4000);
  autoApplySoon(15000, false);
})();
