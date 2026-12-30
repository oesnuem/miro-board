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

  // 지금 백그라운드가 무엇을 하고 있는지 패널 맨 위에 보여 주려고 적어 둬요. (10초마다 살아 있다는 표시)
  const bg = { text: '시작하는 중', index: 'wait', grid: 'wait' };
  function beat(text) {
    if (text) bg.text = text;
    try { localStorage.setItem('osh-status', JSON.stringify({ at: Date.now(), text: bg.text, index: bg.index, grid: bg.grid })); } catch (e) { /* 무시 */ }
  }
  setInterval(() => beat(), 10000);
  beat();
  async function ensureIndex(cfg) {
    if (index) return index;
    if (!indexing) {
      bg.index = 'building'; beat('시즌 보드 제품 목록을 만드는 중 (이게 끝나야 사진·⭐·태그가 들어와요)');
      indexing = C.buildIndex(cfg).then((idx) => { index = idx; indexing = null; bg.index = 'ready';
        const s = idx.stats || {}; const sec = (ms) => Math.round((ms || 0) / 1000);
        beat('준비 완료 · 보드를 열고 ' + sec(Date.now() - T0) + '초 (시작 대기 ' + sec(tPre - T0) + '초 · 설정 읽기 ' + sec(tCfg - tPre) + '초 · 보드 읽기 ' + sec(s.readMs) + '초 · 사진 ' + (s.images || 0) + '장 확인 ' + sec(s.ms - s.readMs) + '초, 새로 읽은 사진 ' + (s.miss || 0) + '장' + (s.rl ? ' · 한도 대기 ' + sec(s.rl.waited) + '초, 한도 오류 ' + s.rl.hits + '번(' + sec(s.rl.hitMs) + '초) ' + (s.rl.err || '') : '') + ')'); return idx; })
        .catch((e) => { indexing = null; bg.index = 'error'; beat('제품 목록을 만들다 멈췄어요: ' + (e && e.message ? e.message : e)); throw e; });
    }
    return indexing;
  }

  // 보드를 열자마자(또는 시즌 보드가 바뀐 뒤) 제품 목록을 미리 만들어 둬요.
  // 그래야 착장안에 처음 넣은 제품에도 ⭐·이전시즌 태그가 바로 달려요.
  let prebuildTimer = null;
  const T0 = Date.now(); let tPre = T0, tCfg = T0; // 준비 시간 진단용
  function prebuildSoon(delay) {
    clearTimeout(prebuildTimer);
    prebuildTimer = setTimeout(async () => {
      try {
        tPre = Date.now();
        const cfg = await C.getConfig();
        tCfg = Date.now();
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
    if (tags) parts.push('이전시즌·캐리재촬영 태그 ' + tags + '개');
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
      if (r.added) notify((r.source ? '시즌 보드' + (r.added > r.source ? '·실물 복제 탭' : '') : '실물 복제 탭') + '에서 ' + r.added + '개를 "착장 사용"으로 표시했어요.');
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
  // 착장안에서 제품을 지우거나 밖으로 뺐을 때: 잠깐 모았다가 회색 표시(시즌 보드·실물 복제·컨텐츠 파트 탭)를 다시 맞춰요.
  let quietApply = false, resyncTimer = null;
  function resyncSoon() {
    clearTimeout(resyncTimer);
    resyncTimer = setTimeout(() => { quietApply = true; autoApply(true); }, 12000);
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
      if (changed) index = null; // 보드 이름·종류가 바뀌었으면(예: 실물 복제로 이름 변경) 제품 목록을 다시 만들어요
      if (!force && !changed && Date.now() - (cfg.lastAutoApply || 0) < 30 * 60000) return;
      if (!force && Date.now() - (cfg.lastAutoApply || 0) < 3 * 60000 && !changed) return; // 다른 사람이 방금 했어요
      const seasons = C.outfitSeasons(cfg);
      if (!seasons.length) return;
      cfg.lastAutoApply = Date.now();
      await C.saveConfig(cfg);
      // 라인시트에서 바뀐 제품명·컬러명은 자동으로 바꾸지 않아요. 패널 3번 '라인시트와 똑같이 맞추기'를 눌렀을 때 한 번에 맞춰요.
      const idx = await ensureIndex(cfg);
      let tags = 0, stars = 0, caps = 0, removed = 0, untag = 0;
      const usedFps = new Set();
      for (const season of seasons) {
        const res = await C.audit(cfg, idx, season);
        for (const w of res.wrongStars) for (const m of w.marks) { try { await C.api.remove(m.item); removed++; } catch (e) { /* 이미 없음 */ } }
        for (const w of res.wrongTags) for (const t of w.tags) { if (await C.removePrevTag(t.item)) untag++; }
        for (const o of res.missingTag) { await C.addPrevTag(o); tags++; if (cfg.snapToCell) { try { await C.snapToCell(await C.api.getById(o.item.id), cfg); } catch (e) { /* 무시 */ } } }
        for (const o of res.missingStar) { await C.addStar(o); stars++; }
        for (const o of res.missingCaption) { if (await C.addCaption(o)) caps++; }
        res.scan.images.forEach((o) => handledAt.set(o.item.id, Date.now()));
        queueSheet(season, res.scan.images, true);
        res.scan.images.forEach((o) => { if (o.fp) usedFps.add(o.fp); });
      }
      // 실물 복제 탭: 착장에 쓴 제품은 회색 덮개, 착장에서 뺀 제품은 덮개 걷기 (보드를 열 때 전체를 맞춰요)
      let copyMsg = '';
      try {
        const cr = await C.syncCopies(idx, usedFps, true);
        if (cr.added || cr.removed) copyMsg = '시즌 보드·실물 복제 탭 ' + (cr.added ? '"착장 사용" 표시 ' + cr.added + '개' : '') + (cr.removed ? ' 표시 걷기 ' + cr.removed + '개' : '');
      } catch (e) { console.error(e); }
      const parts = [];
      if (copyMsg) parts.push(copyMsg);
      if (tags) parts.push('이전시즌·캐리재촬영 태그 ' + tags + '개');
      if (stars) parts.push('별표 ' + stars + '개');
      if (caps) parts.push('제품명 ' + caps + '개');
      if (removed) parts.push('시즌이 지난 제품의 별표 ' + removed + '개 정리');
      if (untag) parts.push('맞지 않는 태그 ' + untag + '개 떼기');
      if (parts.length) notify('보드 이름(' + seasons.join(', ') + ') 기준으로 맞췄어요: ' + parts.join(', '));
      else if (force && !quietApply) notify('보드 이름(' + seasons.join(', ') + ') 기준으로 확인했어요. 고칠 것이 없어요.');
      quietApply = false;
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
        if (r.moved) notify(fc.season + ' 보드를 라인시트 순서로 정렬했어요. (' + r.matched + '개 일치' + (r.unmatched ? ', 라인시트에 없는 제품 ' + r.unmatched + '개는 그대로 둠' : '') + ')');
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
      const cand = (await C.api.get({ id: ids })).filter((t) => t.type === 'text' && isMine(t) && C.strip(t.content).length >= 3 && !/⭐|이전시즌/.test(t.content) && !C.isTagText(C.strip(t.content)));
      // 흰 보드에 붙지 못하고 보드 위에 뜬 글씨(다른 사람이 흰 보드를 선택 중이라 못 붙인 경우)도, 착장안 흰 보드 위에 있으면 처리해요.
      const outfitFrames = [];
      if (cand.some((t) => !t.parentId)) {
        for (const [id, v] of Object.entries(cfg.frames)) { if (v.kind === 'outfit') { try { outfitFrames.push(await C.api.getById(id)); } catch (e) { /* 지워진 프레임 */ } } }
      }
      const texts = [];
      for (let t of cand) {
        if (t.parentId && cfg.frames[t.parentId] && cfg.frames[t.parentId].kind === 'outfit') { texts.push({ t, frame: null }); continue; }
        if (t.parentId) continue;
        const f = outfitFrames.find((o) => Math.abs(t.x - o.x) < o.width / 2 && Math.abs(t.y - o.y) < o.height / 2);
        if (!f) continue;
        try { await C.api.frameAdd(f, t); t = await C.api.getById(t.id); } catch (e) { /* 아직 잠겨 있으면 뜬 채로 진행 */ }
        texts.push({ t, frame: f });
      }
      if (!texts.length) return;
      const idx = await ensureIndex(cfg);
      for (const { t, frame: floatFrame } of texts) {
        // 이미 사진 아래에 달린 제품명이면 건너뛰어요.
        const frame = floatFrame || await C.api.getById(t.parentId);
        const sibs = (await C.api.get({ id: frame.childrenIds })).filter((k) => k.type === 'image' && k.x != null);
        const tx = t.parentId ? t.x : t.x - (frame.x - frame.width / 2), ty = t.parentId ? t.y : t.y - (frame.y - frame.height / 2);
        const above = sibs.some((im) => Math.abs(im.x - tx) < im.width * 0.6 && ty - (im.y + im.height / 2) > -20 && ty - (im.y + im.height / 2) < 250);
        if (above) { nameDone.add(t.id); continue; }
        const typed = C.strip(t.content);
        const r = await C.placeFromName(t, idx, t.parentId ? null : frame);
        if (r && r.img) { nameDone.add(t.id); notify('"' + r.name + '" 사진을 넣었어요.'); } // 못 찾으면 고쳐 쓸 때 다시 찾아요
        else if (r && r.colors) notify('컬러를 붙여 써 주세요 (' + r.colors.map((x) => '_' + x).join(' ') + '): ' + typed, true);
        // 메모(medium, 숄더아님 등)에는 알리지 않고, 제품명처럼 보일 때만(이름_컬러, 또는 코트·패딩·팬츠…로 끝남) 알려요.
        else if (typed.includes('_') || looksLikeProduct(typed)) notify('이 보드의 시즌 보드에 없는 제품명이에요: ' + typed, true);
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
      // 회색 덮개째 복사해 착장안에 붙여 넣었으면, 착장안에 들어온 덮개는 지워요.
      const strayMarks = new Map();
      for (const i of fresh) {
        const inOutfit = fcOf(i.parentId) && fcOf(i.parentId).kind === 'outfit';
        if (!inOutfit) continue;
        if (C.isCopyMark(i)) strayMarks.set(i.id, i);
        // 사진만 이벤트로 들어온 경우: 같은 묶음에 든 덮개도 찾아요.
        if (i.type === 'image' && i.groupId) {
          try { for (const m of await C.api.groupItems(await C.api.getById(i.groupId))) if (C.isCopyMark(m)) strayMarks.set(m.id, m); } catch (e) { /* 무시 */ }
        }
      }
      for (const m of strayMarks.values()) { try { await C.removeMark(m); } catch (e) { /* 무시 */ } }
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

  // ---------- 착장안 격자 지키기 ----------
  // 격자를 잠그지 않아요(잠그면 칸에 글씨를 쓰거나 착장 열에 색을 채울 수 없어요).
  // 대신 실수로 끌거나 지운 격자 줄은 제자리로 되돌리고, 격자 줄에 쓴 글씨는 칸 안 글씨로 옮겨요. 채운 색(하이라이트)은 그대로 둬요.
  const gridSnap = new Map(); // 도형 id → { frameId, kind, x, y, width, height, style }
  const gridPending = new Set();
  const gridLost = new Set();
  let gridTimer = null, gridBusy = false, snapTimer = null;
  const HL_OPACITY = 0.35;
  function snapGridSoon(delay) { clearTimeout(snapTimer); snapTimer = setTimeout(() => snapGrid().catch((e) => console.error(e)), delay); }
  async function makeStrip(f, s) {
    const sh = await C.api.createShape({ shape: 'rectangle', content: '', x: f.x - f.width / 2 + s.x, y: f.y - f.height / 2 + s.y, width: s.width, height: s.height, style: s.style });
    try { await C.api.frameAdd(f, sh); } catch (e) { /* 무시 */ }
    if (s.kind === 'cell') {
      // 새 칸이 사진 위에 올라오지 않게, 그 칸에 놓인 사진·글씨를 다시 맨 앞으로 올려요. (sendToBack은 칸이 흰 보드 뒤로 숨는 경우가 있어서 쓰지 않아요)
      try {
        const fresh = await C.api.getById(f.id);
        const over = (await C.api.get({ id: fresh.childrenIds })).filter((k) => k.type !== 'shape' && k.type !== 'group' && k.x != null &&
          Math.abs(k.x - s.x) < s.width / 2 + 40 && Math.abs(k.y - s.y) < s.height / 2 + 40);
        if (over.length) await miro.board.bringToFront(over);
      } catch (e) { /* 무시 */ }
    } else { try { await miro.board.sendToBack(sh); } catch (e) { /* 무시 */ } }
    gridSnap.set(sh.id, s);
    if (s.kind === 'col') { // 가로줄이 세로줄(착장 열)보다 아래에 있어야 칸을 눌렀을 때 착장 열이 잡혀요
      const rowIds = [...gridSnap].filter(([, v]) => v.frameId === s.frameId && v.kind === 'row').map(([k]) => k);
      if (rowIds.length) { try { await miro.board.sendToBack(await C.api.get({ id: rowIds })); } catch (e) { /* 무시 */ } }
    }
    C.resetGrid(s.frameId);
    return sh;
  }
  // 격자 줄의 "제자리"는 같은 크기의 착장안 흰 보드들이 공통으로 가진 자리로 정해요.
  // (보드를 열기 전에 누가 줄 하나를 끌어 놓았어도, 다른 흰 보드들과 비교해서 바로잡아요)
  async function snapGrid() {
    const cfg = await C.getConfig();
    if (cfg.gridGuard === false) { gridSnap.clear(); return; }
    const R = Math.round;
    const frames = [];
    for (const [fid, fc] of Object.entries(cfg.frames)) {
      if (!fc || fc.kind !== 'outfit') continue;
      const f = await C.api.getById(fid).catch(() => null);
      if (!f || !f.childrenIds || !f.childrenIds.length) continue;
      const strips = [];
      for (const k of await C.api.get({ id: f.childrenIds })) {
        if (k.type !== 'shape' || k.x == null) continue;
        const kind = k.height > f.height * 0.5 && k.width < f.width * 0.5 ? 'col' : (k.width > f.width * 0.8 && k.height < f.height * 0.5 ? 'row'
          : (k.width < f.width * 0.5 && k.height < f.height * 0.5 ? 'cell' : null)); // cell = 칸 하나짜리 격자
        if (kind) strips.push({ k, kind, key: [kind, R(k.x), R(k.y), R(k.width), R(k.height)].join('|') });
      }
      // 칸 격자와 크기가 다른 도형(직접 그린 도형 등)은 격자로 보지 않아요.
      const sizeN = new Map();
      for (const s of strips) if (s.kind === 'cell') { const z = R(s.k.width) + 'x' + R(s.k.height); sizeN.set(z, (sizeN.get(z) || 0) + 1); }
      for (let i = strips.length - 1; i >= 0; i--) if (strips[i].kind === 'cell' && sizeN.get(R(strips[i].k.width) + 'x' + R(strips[i].k.height)) < 10) strips.splice(i, 1);
      if (strips.length) frames.push({ f, strips, size: R(f.width) + 'x' + R(f.height) });
    }
    const seen = new Set();
    const fix = [];
    let remade = 0;
    for (const size of new Set(frames.map((q) => q.size))) {
      const group = frames.filter((q) => q.size === size);
      const count = new Map();
      for (const q of group) for (const key of new Set(q.strips.map((s) => s.key))) count.set(key, (count.get(key) || 0) + 1);
      const canon = group.length > 1 ? [...count].filter(([, n]) => n >= Math.ceil(group.length / 2)).map(([key]) => key) : null;
      for (const q of group) {
        const free = canon ? canon.filter((key) => !q.strips.some((s) => s.key === key)) : [];
        const geoOf = (key) => { const p = key.split('|'); return { kind: p[0], x: +p[1], y: +p[2], width: +p[3], height: +p[4] }; };
        for (const s of q.strips) {
          seen.add(s.k.id);
          if (gridSnap.has(s.k.id)) { if (C.strip(s.k.content)) fix.push(s.k.id); continue; } // 처음 본 자리를 기준으로 삼아요
          let geo = { kind: s.kind, x: s.k.x, y: s.k.y, width: s.k.width, height: s.k.height };
          if (canon && !canon.includes(s.key)) { // 공통 자리에서 벗어난 줄 → 비어 있는 가장 가까운 자리로
            const cand = free.map(geoOf).filter((g) => g.kind === s.kind).sort((a, b) => (Math.abs(a.x - s.k.x) + Math.abs(a.y - s.k.y)) - (Math.abs(b.x - s.k.x) + Math.abs(b.y - s.k.y)))[0];
            if (cand) { geo = cand; free.splice(free.indexOf([cand.kind, cand.x, cand.y, cand.width, cand.height].join('|')), 1); fix.push(s.k.id); }
            else if (s.kind === 'cell') continue; // 들어갈 자리가 없는 도형은 격자가 아니에요
          }
          gridSnap.set(s.k.id, Object.assign({ frameId: q.f.id, style: Object.assign({}, s.k.style) }, geo));
          if (C.strip(s.k.content) && !fix.includes(s.k.id)) fix.push(s.k.id); // 격자 줄에 쓴 글씨가 남아 있으면 칸 안으로 옮겨요
        }
        // 지워져서 없는 줄은 다시 만들어요.
        for (const key of free) {
          const geo = geoOf(key);
          const like = q.strips.find((s) => s.kind === geo.kind);
          if (!like) continue;
          const style = Object.assign({}, like.k.style, { fillColor: 'transparent' });
          try { const sh = await makeStrip(q.f, Object.assign({ frameId: q.f.id, style }, geo)); seen.add(sh.id); remade++; } catch (e) { console.error(e); }
        }
      }
    }
    for (const id of [...gridSnap.keys()]) if (!seen.has(id) && !gridLost.has(id)) gridSnap.delete(id);
    dbg('격자 줄 ' + gridSnap.size + '개 기억, 바로잡을 줄 ' + fix.length + ', 다시 만든 줄 ' + remade);
    bg.grid = 'ready'; beat();
    if (fix.length) queueGrid(fix, false);
  }
  function queueGrid(ids, lost) {
    ids.forEach((id) => (lost ? gridLost : gridPending).add(id));
    clearTimeout(gridTimer);
    gridTimer = setTimeout(processGrid, 1200);
  }
  // 제품명 끝말로 어느 줄(아우터·상의·하의…)에 놓을지 짐작해요. 못 짐작하면 그 착장의 첫 빈칸.
  const ROW_RULES = [
    [7, /슈즈|부츠|스니커즈?|로퍼|샌들|슬리퍼|뮬|힐|펌프스|더비/g],
    [5, /백팩|백|토트|파우치|숄더|가방|클러치/g],
    [6, /캡|비니|햇|모자|머플러|스카프|벨트|장갑|글러브|양말|삭스|타이|목걸이|반지|귀걸이|안경|선글라스|워머|바라클라바|키링/g],
    [1, /코트|자켓|재킷|점퍼|푸퍼|패딩|블루종|가디건|베스트|파카|트렌치|블레이저|아노락|윈드브레이커|무스탕|다운/g],
    [3, /원피스|드레스|점프수트|셋업|수트/g],
    [4, /팬츠|슬랙스|데님|진|스커트|쇼츠|트라우저|레깅스|조거|치노/g],
    [2, /티셔츠|셔츠|니트|탑|스웻|후디|후드|맨투맨|블라우스|슬리브|폴로|풀오버|스웨터|집업|티/g],
  ];
  function rowGuess(name) {
    const base = String(name).split('_')[0].replace(/\s/g, '');
    let best = null, end = -1;
    for (const [row, re] of ROW_RULES) {
      re.lastIndex = 0;
      let m;
      while ((m = re.exec(base))) { if (m.index + m[0].length > end) { end = m.index + m[0].length; best = row; } }
    }
    return best;
  }
  // 맨 윗줄(착장번호 칸)인지
  function isHeader(s) {
    if (s.kind !== 'cell') return false;
    const cells = [...gridSnap.values()].filter((v) => v.frameId === s.frameId && v.kind === 'cell');
    const top = Math.min(...cells.map((v) => v.y));
    const hs = cells.map((v) => v.height).sort((a, b) => a - b);
    return Math.abs(s.y - top) < 2 && s.height < hs[Math.floor(hs.length / 2)] * 0.6;
  }
  function looksLikeProduct(name) {
    const base = String(name).split('_')[0].replace(/\s/g, '');
    for (const [, re] of ROW_RULES) { re.lastIndex = 0; let m; while ((m = re.exec(base))) if (m.index + m[0].length === base.length) return true; }
    return false;
  }
  // 격자 칸(또는 줄)을 더블클릭해서 쓴 글씨 → 칸 안의 진짜 글씨로 옮겨요. (제품명이면 이어서 사진이 들어와요)
  async function gridText(it, s, txt) {
    const head = isHeader(s); // 착장번호 칸에 쓴 글씨는 그 칸 가운데에 글씨로 둬요 (인쇄에도 나오게)
    const cfg = await C.getConfig();
    it.content = '';
    await C.api.sync(it);
    const f = await C.api.getById(s.frameId);
    C.resetGrid(f.id);
    const grid = await C.gridOf(f, cfg.colWidth);
    const imgs = (await C.api.get({ id: f.childrenIds })).filter((k) => (k.type === 'image' || k.type === 'text') && k.x != null);
    const empty = (c, r) => !imgs.some((k) => k.x >= c[0] && k.x < c[1] && k.y >= r[0] && k.y < r[1]);
    const rows = grid.rows.slice(1); // 맨 윗줄은 착장번호
    const within = (list, a, b) => list.filter((q) => q[0] >= a - 2 && q[1] <= b + 2);
    let col = null, row = null;
    if (s.kind === 'cell') { // 쓴 바로 그 칸
      col = [s.x - s.width / 2, s.x + s.width / 2];
      row = [s.y - s.height / 2, s.y + s.height / 2];
    } else if (s.kind === 'col') {
      col = within(grid.cols, s.x - s.width / 2, s.x + s.width / 2)[0] || [s.x - s.width / 2, s.x + s.width / 2];
      const want = rowGuess(txt);
      const order = [];
      if (want && rows[want - 1]) order.push(rows[want - 1]);
      if (want) order.push(...rows.slice(7)); // 그 줄이 찼으면 아래 여분 줄
      order.push(...rows);
      row = order.find((r) => empty(col, r)) || order[0];
    } else {
      row = [s.y - s.height / 2, s.y + s.height / 2];
      col = grid.cols.find((c) => empty(c, row)) || grid.cols[0];
    }
    if (!col || !row) return;
    // 같은 이름의 글씨가 이미 그 칸에 있으면(방금 옮긴 글씨가 편집 중에 다시 적힌 경우) 또 만들지 않아요.
    if (s.kind === 'cell' && imgs.some((k) => k.type === 'text' && k.x >= col[0] && k.x < col[1] && k.y >= row[0] && k.y < row[1] && C.normName(k.content) === C.normName(txt))) return;
    const t = await C.api.createText({ content: '<p>' + txt.replace(/[<>&]/g, '') + '</p>',
      x: f.x - f.width / 2 + (col[0] + col[1]) / 2, y: f.y - f.height / 2 + row[0] + (row[1] - row[0]) * (head ? 0.5 : 0.86),
      width: Math.round((col[1] - col[0]) * 0.94), style: { fontSize: 36, textAlign: 'center', fontFamily: 'noto_sans' } });
    // 다른 사람이 흰 보드를 선택 중이면 잠겨서 실패해요. 몇 번 더 해 보고, 끝내 못 붙여도 사진은 찾아 넣어요.
    for (let k = 0; k < 3; k++) {
      try { await C.api.frameAdd(f, t); break; } catch (e) { await new Promise((r) => setTimeout(r, 1200)); }
    }
    if (!head) queueName([t.id]);
  }
  async function processGrid() {
    if (gridBusy) { gridTimer = setTimeout(processGrid, 1000); return; }
    gridBusy = true;
    try {
      const cfg = await C.getConfig();
      const ids = [...gridPending]; gridPending.clear();
      const lost = [...gridLost]; gridLost.clear();
      if (cfg.gridGuard === false) return;
      let moved = 0, remade = 0;
      for (const id of ids) {
        const s = gridSnap.get(id);
        if (!s) continue;
        const it = await C.api.getById(id).catch(() => null);
        if (!it) continue;
        const txt = C.strip(it.content);
        if (txt) { try { await gridText(it, s, txt); } catch (e) { console.error(e); } }
        const st = it.style || {};
        let dirty = false;
        if (st.fillColor && st.fillColor !== 'transparent' && (st.fillOpacity == null || Number(st.fillOpacity) > 0.6)) { it.style.fillOpacity = HL_OPACITY; dirty = true; } // 사진·격자선이 비치게 연하게
        const f = await C.api.getById(s.frameId).catch(() => null);
        if (!f) continue;
        if (it.parentId !== s.frameId) { // 프레임 밖으로 끌려 나갔어요
          it.x = f.x - f.width / 2 + s.x; it.y = f.y - f.height / 2 + s.y; it.width = s.width; it.height = s.height;
          await C.api.sync(it);
          try { await C.api.frameAdd(f, it); } catch (e) { /* 무시 */ }
          moved++; dirty = false;
        } else if (Math.abs(it.x - s.x) > 1 || Math.abs(it.y - s.y) > 1 || Math.abs(it.width - s.width) > 1 || Math.abs(it.height - s.height) > 1) {
          it.x = s.x; it.y = s.y; it.width = s.width; it.height = s.height;
          dirty = true; moved++;
        }
        if (dirty) await C.api.sync(it);
        // 착장번호 칸의 색을 바꾸면 그 착장 열 전체를 같은 색으로 맞춰요. (열 하이라이트)
        const fillOf = (q) => (q && q.fillColor && q.fillColor !== 'transparent' ? q.fillColor : 'transparent');
        if (isHeader(s) && fillOf(it.style) !== fillOf(s.style)) {
          const ids = [...gridSnap].filter(([k, v]) => k !== id && v.frameId === s.frameId && v.kind === 'cell' && Math.abs(v.x - s.x) < 2).map(([k]) => k);
          for (const c of ids.length ? await C.api.get({ id: ids }) : []) {
            c.style.fillColor = fillOf(it.style);
            c.style.fillOpacity = fillOf(it.style) === 'transparent' ? 1 : HL_OPACITY;
            await C.api.sync(c);
            gridSnap.get(c.id).style = Object.assign({}, c.style);
          }
        }
        s.style = Object.assign({}, it.style);
        C.resetGrid(s.frameId);
      }
      for (const id of lost) {
        const s = gridSnap.get(id);
        if (!s) continue;
        gridSnap.delete(id);
        const f = await C.api.getById(s.frameId).catch(() => null);
        if (!f) continue; // 흰 보드째 지운 거면 그대로 둬요
        await makeStrip(f, s);
        remade++;
      }
      if (moved || remade) notify('착장안 격자 줄이 ' + (remade ? '지워져서' : '움직여서') + ' 제자리로 되돌렸어요. (제품 사진을 선택했는지 확인해 주세요)');
    } catch (e) { console.error(e); dbg('processGrid 오류: ' + (e && e.message)); }
    finally { gridBusy = false; }
  }

  async function init() {
    if (window.__oshDebug) { dbg('init ' + location.pathname + ' core=' + !!window.OutfitCore); setTimeout(() => notify('[디버그] 백그라운드 시작'), 3000); }
    miro.board.ui.on('icon:click', async () => {
      await miro.board.ui.openPanel({ url: 'panel.html?t=' + Date.now() });
    });
    const queueOutfit = (items) => {
      if (window.__oshDebug) notify('[디버그] 이벤트 ' + (items || []).map((i) => i.type).join(','));
      const cand = (items || []).filter((i) => i.type === 'image' || i.type === 'group' || C.isCopyMark(i));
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
        const gs = (ev.items || []).filter((i) => i.type === 'shape' && gridSnap.has(i.id));
        if (gs.length) queueGrid(gs.map((i) => i.id), false);
        if ((ev.items || []).some((i) => i.type === 'frame')) snapGridSoon(8000);
        const changed = (ev.items || []).filter((i) => i.type === 'text' || i.type === 'image');
        if (changed.length) queueTidy(changed.map((i) => i.id), 8000);
        const ts = (ev.items || []).filter((i) => i.type === 'text');
        if (ts.length) queueName(ts.map((i) => i.id));
        queueOutfit(ev.items);
        // 착장안에 있던 제품을 착장안 밖으로 끌어냈으면 회색 표시를 걷어요.
        const out = (ev.items || []).filter((i) => i.type === 'image' && handledAt.has(i.id));
        if (out.length) {
          C.getConfig().then((cfg) => {
            if (out.some((i) => (cfg.frames[i.parentId] || {}).kind !== 'outfit')) resyncSoon();
          }).catch(() => {});
        }
      });
    } catch (e) { /* 지원하지 않음 */ }
    // 격자 줄에 글씨를 쓰거나 색을 채우는 건 미로가 따로 알려 주지 않아서, 그 줄의 선택이 풀릴 때 확인해요.
    try {
      let prevSel = [];
      let watch = null, lastSeen = '';
      // 칸에 제품명을 다 쓰고 선택을 풀지 않아도(Esc만 눌러도) 사진을 불러오게, 선택된 칸의 글씨를 2초마다 확인해요.
      // 시즌 보드에 있는 제품명과 정확히 같고, 2초 동안 그대로일 때만 불러와요. (쓰는 도중에 끼어들지 않게)
      const check = async () => {
        if (prevSel.length !== 1) return;
        const id = prevSel[0];
        try {
          const it = await miro.board.getById(id);
          const txt = C.strip(it.content);
          const seen = id + '|' + txt;
          const stable = seen === lastSeen;
          lastSeen = seen;
          if (!txt || !stable) return;
          if (!index) { ensureIndex(await C.getConfig()).catch(() => {}); return; }
          if (C.findByName(index, txt)) { lastSeen = ''; queueGrid([id], false); }
        } catch (e) { /* 무시 */ }
      };
      miro.board.ui.on('selection:update', (ev) => {
        const cur = (ev.items || []).filter((i) => i.type === 'shape' && gridSnap.has(i.id)).map((i) => i.id);
        const left = prevSel.filter((id) => !cur.includes(id));
        prevSel = cur;
        clearInterval(watch); watch = null; lastSeen = '';
        if (cur.length === 1) watch = setInterval(check, 2000);
        if (left.length) queueGrid(left, false);
      });
    } catch (e) { /* 지원하지 않음 */ }
    try {
      miro.board.ui.on('items:delete', (ev) => {
        const ids = (ev.items || []).map((i) => i.id).filter((id) => gridSnap.has(id));
        if (ids.length) queueGrid(ids, true);
        // 착장안에 있던 제품 사진을 지웠으면 회색 표시를 걷어요.
        const imgs = (ev.items || []).filter((i) => i.type === 'image');
        if (imgs.length) {
          C.getConfig().then((cfg) => {
            if (imgs.some((i) => handledAt.has(i.id) || (cfg.frames[i.parentId] || {}).kind === 'outfit')) resyncSoon();
          }).catch(() => {});
        }
      });
    } catch (e) { /* 지원하지 않음 */ }
    // 다른 사람이(또는 다른 창에서) 프레임 제목을 바꾼 것도 1분 안에 알아채서 반영해요.
    setInterval(() => { if (!autoBusy && !busy) { C.resetTitles(); autoApply(false); } }, 60000);
    // 패널에서 설정을 바꾸면 목록을 새로 만들도록 신호를 받습니다.
    try {
      const ch = new BroadcastChannel('outfit-star-helper');
      ch.onmessage = (m) => {
        if (m.data === 'config-changed') { index = null; prebuildSoon(3000); autoApplySoon(8000, false); gridSnap.clear(); snapGridSoon(4000); }
        if (m.data === 'force-apply') { C.resetTitles(); autoApplySoon(500, true); }
      };
    } catch (e) { /* 지원하지 않는 브라우저 */ }
  }

  init();
  prebuildSoon(300); // 제품 목록부터 바로 만들어요
  autoApplySoon(15000, false);
  snapGridSoon(4000);
})();
