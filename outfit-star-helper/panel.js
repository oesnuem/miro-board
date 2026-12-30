/*
 * 착장안 별표 도우미 - 패널
 * 보드 지정(종류 + 시즌), 설정, 시즌별 전체 검수 화면입니다.
 */
(function () {
  'use strict';
  const C = window.OutfitCore;
  const $ = (id) => document.getElementById(id);
  let cfg = null;
  let lastIndex = null;
  let lastResult = null;

  function broadcastChanged() {
    try { new BroadcastChannel('outfit-star-helper').postMessage('config-changed'); } catch (e) { /* 무시 */ }
    lastIndex = null;
  }
  function status(msg) { $('status').textContent = msg || ''; }
  const curSeason = () => $('auditSeason').value || '';

  // 맨 위 초록 카드: 지금 이 보드에서 무엇이 자동으로 돌아가는지 한눈에 보여 줘요.
  function renderStatus() {
    if (!cfg) return;
    const season = curSeason();
    const n = (fn) => Object.values(cfg.frames).filter(fn).length;
    const outfit = n((v) => v.kind === 'outfit' && v.season === season);
    const clothes = n((v) => (v.kind === 'clothes' || v.kind === 'acc') && v.season === season);
    const ls = cfg.linesheets && cfg.linesheets[season];
    const li = [];
    li.push(outfit ? season + ' 착장안 흰 보드 ' + outfit + '개' : '<span class="warn">착장안 첫 흰 보드 제목을 시즌(예: 27SP)으로 달아 주세요</span>');
    li.push(clothes ? season + ' NEW 시즌 보드 ' + clothes + '개 (의류·ACC)' : '<span class="warn">' + esc(season || '시즌') + ' 의류 보드가 없어요</span>');
    li.push(cfg.sheetApi ? '구글 시트 라인시트 연결됨 (정렬 · 컨텐츠 파트 회색 처리)' : (ls ? '<span class="warn">구글 시트 미연결</span> · 붙여 넣은 라인시트 ' + ls.items.length + '개로 정렬만' : '<span class="warn">라인시트 없음 (3번에서 연결)</span>'));
    $('statusList').innerHTML = li.map((x) => '<li>· ' + x + '</li>').join('') + '<li id="bgLine"></li>';
    renderBg();
    $('pdfSeason').textContent = (season ? season + ' ' : '') + '착장안 전체 PDF 만들기';
    $('lsBoardName').textContent = (season || '27SP') + ' 의류';
  }
  // 백그라운드(자동 처리)가 지금 준비됐는지 보여 줘요. 보드를 연 직후에는 준비에 몇 분 걸려요.
  function renderBg() {
    const el = $('bgLine');
    if (!el) return;
    let s = null;
    try { s = JSON.parse(localStorage.getItem('osh-status') || 'null'); } catch (e) { /* 무시 */ }
    const age = s ? Math.round((Date.now() - s.at) / 1000) : null;
    if (!s || age > 45) el.innerHTML = '· <span class="warn">자동 처리가 꺼져 있어요.</span> 이 패널을 닫았다 다시 열거나 보드를 새로고침해 주세요.';
    else if (s.index === 'ready' && s.grid === 'ready') el.innerHTML = '· <b>자동 처리 준비 완료</b> (칸에 제품명을 쓰면 사진이 들어와요)' + (/초/.test(s.text || '') ? '<br><span style="font-size:11px;opacity:.7">' + esc(String(s.text).replace('준비 완료 · ', '')) + '</span>' : '');
    else el.innerHTML = '· <span class="warn">자동 처리 준비 중…</span> ' + esc(s.text || '') + (s.grid === 'ready' ? '' : ' · 격자 확인 중');
  }
  setInterval(renderBg, 3000);
  function esc(s) { return String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])); }

  async function zoomTo(id) {
    try {
      const it = await miro.board.getById(id);
      await miro.board.viewport.zoomTo(it);
      await miro.board.select({ id });
    } catch (e) { miro.board.notifications.showError('항목을 찾지 못했어요.'); }
  }

  async function frameLabel(f) {
    if (f.title) return f.title;
    try { const l = (await frameLabels())[f.id]; if (l) return l; } catch (e) { /* 무시 */ }
    return '제목 없는 프레임';
  }

  // 프레임 이름: 보드의 글씨를 한 번만 불러와서, 시즌 글씨(26WI 등) → 보드 이름 글씨 → 가장 큰 글씨 순으로 골라요.
  let labelCache = null;
  async function frameLabels() {
    if (labelCache) return labelCache;
    const byFrame = {};
    for (const t of await C.api.get({ type: 'text' })) if (t.parentId) (byFrame[t.parentId] = byFrame[t.parentId] || []).push(t);
    labelCache = {};
    for (const [fid, ts] of Object.entries(byFrame)) {
      const clean = (t) => C.strip(t.content).replace(/&[^;]+;/g, '').trim();
      const list = ts.filter((t) => clean(t)).sort((a, b) => ((b.style && b.style.fontSize) || 0) - ((a.style && a.style.fontSize) || 0));
      const pick = list.find((t) => C.parseSeason(clean(t)) && clean(t).length <= 14)
        || list.find((t) => /캐리\s*재촬영|기본\s*티셔츠|이전\s*시즌|ACC/i.test(clean(t))) || list[0];
      if (pick) labelCache[fid] = clean(pick).slice(0, 30);
    }
    return labelCache;
  }

  async function renderFrames() {
    const byKind = {};
    for (const [id, fc] of Object.entries(cfg.frames)) (byKind[fc.kind] = byKind[fc.kind] || []).push([id, fc]);
    // 개수는 바로 보여 주고, 프레임 이름은 불러온 뒤 채워요.
    const draw = (labels) => {
      let html = '';
      for (const kind of Object.keys(C.KINDS)) {
        const list = (byKind[kind] || []).sort((a, b) => (C.seasonOrder(b[1].season) || 0) - (C.seasonOrder(a[1].season) || 0));
        html += '<details' + (openKinds.has(kind) ? ' open' : '') + ' data-kind="' + kind + '"><summary>' + esc(C.KINDS[kind].label) + ' <span class="count">' + list.length + '</span></summary><ul>';
        list.forEach(([id, fc], k) => {
          const label = labels ? (labels[id] || (kind === 'outfit' ? '착장 보드 ' + (k + 1) : '제목 없는 프레임')) : '불러오는 중…';
          const season = fc.season ? '<span class="tag">' + esc(fc.season) + '</span>' : '';
          html += '<li><span class="name">' + season + esc(label) + '</span><a data-zoom="' + id + '">보기</a></li>';
        });
        html += '</ul></details>';
      }
      $('frameList').innerHTML = html;
    };
    draw(labelCache);
    renderSeasonSelect();
    if (!labelCache) { try { draw(await frameLabels()); } catch (e) { /* 이름 없이 둬요 */ } }
  }
  const openKinds = new Set();

  function renderSeasonSelect() {
    const seasons = C.outfitSeasons(cfg);
    const cur = $('auditSeason').value;
    $('auditSeason').innerHTML = seasons.map((s) => '<option' + (s === cur ? ' selected' : '') + '>' + esc(s) + '</option>').join('');
  }

  async function assign(kind) {
    const sel = (await miro.board.getSelection()).filter((i) => i.type === 'frame');
    if (!sel.length) { miro.board.notifications.showError('보드에서 프레임을 먼저 선택해 주세요.'); return; }
    const typed = $('season').value.trim();
    const typedSeason = typed ? C.parseSeason(typed) : null;
    if (typed && !typedSeason) { miro.board.notifications.showError('시즌은 26WI, 27SP처럼 입력해 주세요.'); return; }
    let ok = 0;
    const failed = [];
    for (const f of sel) {
      if (!kind) { delete cfg.frames[f.id]; ok++; continue; }
      let season = null;
      if (C.KINDS[kind].needsSeason) {
        season = typedSeason ? typedSeason.code : await C.detectSeason(f);
        if (!season) { failed.push(f); continue; }
      }
      cfg.frames[f.id] = { kind, season };
      ok++;
    }
    await C.saveConfig(cfg);
    broadcastChanged();
    if (ok) miro.board.notifications.showInfo(ok + '개 프레임을 ' + (kind ? C.KINDS[kind].label : '지정 해제') + '로 저장했어요.');
    if (failed.length) miro.board.notifications.showError(failed.length + '개 프레임은 시즌을 못 읽었어요. 시즌 칸에 입력하고 다시 눌러 주세요.');
    await renderFrames();
  }

  function itemRow(label, id, extra) {
    return '<li><span class="name">' + (extra || '') + esc(label) + '</span><a data-zoom="' + id + '">보기</a></li>';
  }

  async function renderResults(res) {
    status('제품명 불러오는 중…');
    const names = new Map();
    const need = new Set();
    res.missingStar.forEach((o) => need.add(o.entry.sourceId));
    res.duplicateStars.forEach((d) => need.add(d.entry.sourceId));
    res.missingTag.forEach((o) => need.add(o.entry.sourceId));
    res.missingCaption.forEach((o) => need.add(o.entry.sourceId));
    res.unused.forEach((e) => need.add(e.sourceId));
    res.future.forEach((o) => need.add(o.entry.sourceId));
    const needIds = [...need];
    const got = await C.pmap(needIds, 8, (id) => C.nameOf(id));
    needIds.forEach((id, k) => names.set(id, got[k] || '이름 없는 제품'));
    const nm = (sourceId) => names.get(sourceId) || '이름 없는 제품';
    const roleTag = (o) => o.entry ? '<span class="tag">' + esc(C.ROLES[o.entry.role].label) + '</span>' : '';

    let html = '';
    if (res.scan.tableInOutfit) html += '<p class="muted">⚠ 착장안 프레임 안에 표가 있어요. 표 칸에 들어간 사진은 검수할 수 없어요.</p>';
    html += '<p class="muted">' + esc(res.season) + ' 착장안 사진 ' + res.scan.images.length + '장을 확인했어요.</p>';

    html += '<h2>별표 누락 <span class="count">' + res.missingStar.length + '</span></h2>';
    if (res.missingStar.length) html += '<div class="row"><button id="fixStars">누락 별표 모두 달기</button></div>';
    html += '<ul>' + res.missingStar.map((o) => itemRow(nm(o.entry.sourceId), o.item.id, roleTag(o))).join('') + '</ul>';

    html += '<h2>중복 별표 <span class="count">' + res.duplicateStars.length + '</span></h2>';
    html += '<div class="muted">첫 착장이 아닌 곳에도 별표가 달린 제품이에요. 직접 확인 후 지워 주세요.</div><ul>';
    for (const d of res.duplicateStars) {
      html += itemRow(nm(d.entry.sourceId) + ' — 첫 착장', d.first.item.id);
      d.extra.forEach((o, k) => { html += itemRow('　└ 중복 ' + (k + 1), o.item.id); });
    }
    html += '</ul>';

    html += '<h2>이전시즌·캐리재촬영 태그 누락 <span class="count">' + res.missingTag.length + '</span></h2>';
    if (res.missingTag.length) html += '<div class="row"><button id="fixTags">누락 태그 모두 달기</button></div>';
    html += '<ul>' + res.missingTag.map((o) => itemRow(nm(o.entry.sourceId), o.item.id)).join('') + '</ul>';

    html += '<h2>제품명 누락 <span class="count">' + res.missingCaption.length + '</span></h2>';
    if (res.missingCaption.length) html += '<div class="row"><button id="fixCaps">누락 제품명 모두 달기</button></div>';
    html += '<ul>' + res.missingCaption.map((o) => itemRow(nm(o.entry.sourceId), o.item.id, roleTag(o))).join('') + '</ul>';

    html += '<h2>아직 착장에 안 쓰인 ' + esc(res.season) + ' 뉴 제품 <span class="count">' + res.unused.length + '</span></h2><ul>';
    html += res.unused.map((e) => itemRow(nm(e.sourceId), e.sourceId)).join('');
    html += '</ul>';

    if (res.future.length) {
      html += '<h2>나중 시즌 제품 <span class="count">' + res.future.length + '</span></h2>';
      html += '<div class="muted">' + esc(res.season) + '보다 나중 시즌 보드의 제품이에요. 착장안 시즌 지정이 맞는지 확인해 주세요.</div><ul>';
      html += res.future.map((o) => itemRow(nm(o.entry.sourceId), o.item.id)).join('') + '</ul>';
    }

    html += '<details><summary><b>출처를 못 찾은 사진 <span class="count">' + res.unknown.length + '</span></b></summary>';
    html += '<div class="muted">어느 보드에도 없는 사진이에요. 착장 이미지(모델 사진)가 아니라면 출처 보드 지정이 빠졌는지 확인해 주세요.</div><ul>';
    html += res.unknown.map((o, k) => itemRow('사진 ' + (k + 1), o.item.id)).join('');
    html += '</ul></details>';

    if (lastIndex && lastIndex.copies && lastIndex.copies.size) {
      html += '<h2>착장에 쓴 제품 회색 표시</h2><div class="muted">착장에 쓴 제품은 시즌 보드와 실물 복제 탭에서 회색 "착장 사용"으로 덮고, 착장에서 뺀 제품은 덮개를 걷어요.</div>' +
        '<div class="row"><button id="syncCopies">회색 표시 다시 맞추기</button></div>';
    }
    $('results').innerHTML = html;
    if ($('syncCopies')) $('syncCopies').onclick = async () => {
      status('회색 표시 맞추는 중…');
      const used = new Set(res.scan.images.map((o) => o.fp).filter(Boolean));
      const r = await C.syncCopies(lastIndex, used, true);
      status('시즌 보드·실물 복제 탭: 회색 처리 ' + r.added + '개 · 덮개 걷기 ' + r.removed + '개');
    };
    if ($('fixStars')) $('fixStars').onclick = () => fix('missingStar', C.addStar, '별표');
    if ($('fixTags')) $('fixTags').onclick = () => fix('missingTag', C.addPrevTag, '태그');
    if ($('fixCaps')) $('fixCaps').onclick = () => fix('missingCaption', C.addCaption, '제품명');
    status('검수 완료');
  }

  const progress = (label, d, t) => status(label + ' ' + d + ' / ' + t);

  async function runPdf(frames, name) {
    const st = $('pdfStatus');
    $('pdfSel').disabled = $('pdfSeason').disabled = true;
    try {
      st.textContent = 'PDF 준비 중…';
      const d = new Date();
      const stamp = d.getFullYear() + String(d.getMonth() + 1).padStart(2, '0') + String(d.getDate()).padStart(2, '0');
      const fileName = name + ' ' + stamp + '.pdf';
      const mode = (document.querySelector('input[name=pdfMode]:checked') || {}).value || 'both'; // none | both
      const textPt = (mode === 'text' || mode === 'both') ? 4.5 : null;
      const zoomPhoto = mode === 'photo' || mode === 'both';
      const r = await window.OutfitPdf.makePdf(frames, fileName, (p, pt, i, it) => {
        st.textContent = p + '/' + pt + '쪽 만드는 중 · 사진 ' + i + '/' + it;
      }, { textPt, zoomPhoto });
      st.innerHTML = 'PDF ' + r.pages + '쪽을 만들었어요 (' + (r.size / 1048576).toFixed(1) + 'MB). 내려받기가 시작되지 않으면 ' +
        '<a href="' + r.url + '" download="' + esc(fileName) + '" target="_blank">여기를 눌러 저장</a>하거나 ' +
        '<a href="#" id="pdfOpen">새 창에서 열기</a>를 눌러 주세요.' +
        (r.stats ? '<br>사진 화질: 원본 ' + r.stats.orig + '장' + (r.stats.low ? ', <b style="color:#c00">원본을 못 받아 저화질로 넣은 사진 ' + r.stats.low + '장</b> (잠시 뒤 다시 만들어 주세요)' : '') +
          (isFinite(r.stats.minPx) ? ' · 인쇄 해상도 최소 ' + r.stats.minPx + 'dpi' : '') +
          (r.stats.cellMm ? '<br>' + (r.stats.paper || '') + ' · 한 칸 너비 약 ' + (r.stats.cellMm / 10).toFixed(1) + 'cm (인쇄할 때 이 용지·실제 크기로)' : '') +
          (r.stats.cutImages ? '<br><b style="color:#c00">아래 2칸에 있는 사진 ' + r.stats.cutImages + '장은 인쇄에서 빠졌어요.</b>' : '') : '');
      const op = document.getElementById('pdfOpen');
      if (op) op.onclick = (ev) => { ev.preventDefault(); window.open(r.url, '_blank'); };
    } catch (e) {
      console.error(e);
      st.textContent = 'PDF를 만들지 못했어요: ' + (e && e.message ? e.message : e);
    } finally {
      $('pdfSel').disabled = $('pdfSeason').disabled = false;
    }
  }

  async function runAudit() {
    $('runAudit').disabled = true;
    try {
      cfg = await C.getConfig();
      const season = $('auditSeason').value;
      if (!season) { status('착장안 프레임을 먼저 지정해 주세요.'); return; }
      status(lastIndex ? '착장안 확인 중…' : '시즌 보드 제품 목록 만드는 중… (처음 한 번만 30초~1분)');
      if (!lastIndex) lastIndex = await C.buildIndex(cfg, progress);
      lastResult = await C.audit(cfg, lastIndex, season, progress);
      await renderResults(lastResult);
    } catch (e) {
      console.error(e);
      status('오류: ' + (e && e.message ? e.message : e));
    } finally {
      $('runAudit').disabled = false;
    }
  }

  async function fix(listName, fn, label) {
    if (!lastResult) return;
    const list = lastResult[listName];
    let n = 0, k = 0;
    for (const o of list) {
      k++;
      if (await fn(o)) n++;
      status(label + ' 다는 중 ' + k + ' / ' + list.length);
    }
    miro.board.notifications.showInfo(label + ' ' + n + '개를 달았어요.');
    await runAudit();
  }

  // ---------- 아더컬러 · 같이 쓴 제품 ----------
  // 사진 썸네일: 보드에는 아무것도 추가하지 않고, 패널 안에서만 보여 줘요. (보드가 무거워지지 않아요)
  const thumbCache = new Map();
  let thumbRun = 0;
  function thumb(label, id, tagHtml) {
    return '<a class="th" data-zoom="' + id + '" title="' + esc(label) + ' — 누르면 그 사진으로 이동"><span class="ph"><img data-thumb="' + id + '" alt="" /></span>' +
      (tagHtml || '') + '<span class="cap">' + esc(label) + '</span></a>';
  }
  async function loadThumbs() {
    const run = ++thumbRun;
    for (const el of $('suggestList').querySelectorAll('img[data-thumb]')) {
      if (run !== thumbRun) return; // 다른 제품을 눌렀으면 그만
      const id = el.getAttribute('data-thumb');
      try {
        if (!thumbCache.has(id)) {
          const it = await C.api.getById(id);
          thumbCache.set(id, it && it.type === 'image' ? await C.api.dataUrl(it) : '');
        }
        const u = thumbCache.get(id);
        if (u) el.src = u; else el.parentNode.classList.add('none');
      } catch (e) { el.parentNode.classList.add('none'); }
    }
  }
  function renderSuggest() {
    let list = [];
    try { list = JSON.parse(localStorage.getItem('osh-suggest') || '[]'); } catch (e) { /* 무시 */ }
    const sg = list[0];
    if (!sg || !sg.outfits) { thumbRun++; $('suggestList').innerHTML = '<p class="muted">착장안에서 제품 사진을 누르면 여기에 사진으로 떠요.</p>'; return; }
    let html = '<div class="sel"><a class="th" data-zoom="' + sg.itemId + '"><span class="ph"><img data-thumb="' + sg.itemId + '" alt="" /></span></a>' +
      '<div><h3 style="margin:0 0 2px">' + esc(sg.name) + '</h3><div class="muted">쓴 착장 ' + sg.outfits.length + '개 · 다른 컬러 ' + sg.others.length + '개</div></div></div>';
    html += '<div class="muted"><b>이 제품을 쓴 착장</b> · 같이 코디한 제품</div>';
    for (const of of sg.outfits) {
      html += '<div style="margin:6px 0 2px"><span class="tag"' + (of.current ? ' style="background:#4262ff;color:#fff"' : '') + '>착장 ' + of.no + (of.current ? ' · 선택' : '') + '</span>' +
        '<a data-zoom="' + of.itemId + '" style="font-size:12px">보기</a></div>';
      html += of.items.length ? '<div class="thumbs">' + of.items.map((q) => thumb(q.name, q.itemId)).join('') + '</div>' : '<div class="muted">같이 코디한 제품이 아직 없어요.</div>';
    }
    html += '<div class="muted" style="margin-top:10px"><b>다른 컬러</b> · 착장에 쓴 컬러는 착장 사진, 안 쓴 컬러는 시즌 보드 사진</div>';
    if (sg.others.length) {
      html += '<div class="thumbs">' + sg.others.map((q) => q.used
        ? thumb(q.color || q.name, q.usedIn[0].itemId, '<span class="tag">착장 ' + q.usedIn.map((u) => u.no).join(', ') + '</span>')
        : thumb(q.color || q.name, q.sourceId, '<span class="tag" style="background:#fff3cd;color:#8a6d00">아직 안 씀</span>')).join('') + '</div>';
    } else html += '<div class="muted">다른 컬러가 없어요.</div>';
    $('suggestList').innerHTML = html;
    loadThumbs();
  }
  let suggestBusy = false, suggestLast = null;
  async function suggestSelected(auto) {
    const sel = (await miro.board.getSelection()).filter((i) => i.type === 'image');
    if (sel.length !== 1) { if (!auto) $('suggestStatus').textContent = '착장안 사진을 하나 선택해 주세요.'; return; }
    if (auto && (suggestBusy || suggestLast === sel[0].id)) return;
    suggestBusy = true;
    try {
      cfg = await C.getConfig();
      const fc = cfg.frames[sel[0].parentId];
      if (!fc || fc.kind !== 'outfit') { if (!auto) $('suggestStatus').textContent = '착장안 흰 보드 안의 사진을 선택해 주세요.'; return; }
      suggestLast = sel[0].id;
      $('suggestStatus').textContent = lastIndex ? '찾는 중…' : '시즌 보드 제품 목록 만드는 중… (처음 한 번만 30초~1분)';
      if (!lastIndex) lastIndex = await C.buildIndex(cfg);
      const res = await C.audit(cfg, lastIndex, fc.season);
      const o = res.scan.images.find((x) => x.item.id === sel[0].id);
      const sg = o ? await C.suggestFor(o, lastIndex, res, cfg) : null;
      if (!sg) { $('suggestStatus').textContent = '이 사진의 출처 제품을 찾지 못했어요.'; return; }
      localStorage.setItem('osh-suggest', JSON.stringify([sg]));
      $('suggestStatus').textContent = '';
      renderSuggest();
    } catch (e) { console.error(e); $('suggestStatus').textContent = '오류: ' + (e && e.message ? e.message : e); }
    finally { suggestBusy = false; }
  }

  // ---------- 라인시트 ----------
  async function lsInfo() {
    const season = curSeason();
    cfg = await C.getConfig();
    const pasted = cfg.linesheets && cfg.linesheets[season];
    let html = '';
    if (cfg.sheetApi) {
      try {
        const items = await C.sheetLineSheet(cfg, true, season);
        html = items.nosheet
          ? '<span class="warn">' + esc(season) + ' 라인시트는 연결돼 있지 않아요.</span> <span class="muted">김은서에게 알려 주세요. (연결 스크립트에 시즌 시트 추가)</span>'
          : '<span class="ok">✓ ' + esc(season) + ' 라인시트(구글 시트)와 연결됨</span> <span class="muted">(Line sheet 탭 제품·컬러 ' + items.length + '개 · 시트를 고치면 바로 반영)</span>';
      } catch (e) {
        html = '<span class="warn">구글 시트 연결에 실패했어요.</span> <span class="muted">' + esc(e && e.message ? e.message : e) + (pasted ? ' · 붙여 넣은 라인시트 ' + pasted.items.length + '개로 정렬해요.' : '') + '</span>';
      }
    } else if (pasted) {
      html = '<span class="warn">구글 시트와 아직 연결되지 않았어요.</span> <span class="muted">붙여 넣은 라인시트 ' + pasted.items.length + '개(' + new Date(pasted.at).toLocaleDateString() + ')로 정렬만 해요. 회색 처리는 연결해야 돼요.</span>';
    } else {
      html = '<span class="warn">라인시트가 아직 없어요.</span> <span class="muted">아래 "구글 시트 연결 설정"을 열어 주세요.</span>';
    }
    $('lsInfo').innerHTML = html;
    renderStatus();
  }
  async function sheetSave(clear) {
    const v = clear ? '' : $('sheetApi').value.trim();
    if (!clear && !/^https:\/\/script\.google\.com\/macros\/s\/[^/]+\/exec(\?.*)?$/.test(v)) { $('lsStatus').textContent = '연결 주소는 https://script.google.com/macros/s/…/exec?key=… 모양이어야 해요.'; return; }
    cfg = await C.getConfig();
    cfg.sheetApi = v;
    await C.saveConfig(cfg);
    broadcastChanged();
    $('sheetApi').value = '';
    $('lsStatus').textContent = clear ? '연결을 끊었어요.' : '연결을 저장했어요.';
    await lsInfo();
  }
  // 라인시트와 똑같이 맞추기: 바뀐 제품명·컬러명을 보드 제품명에 반영하고, 시즌 보드를 라인시트 순서로 정렬해요.
  async function lsSync() {
    const season = curSeason();
    cfg = await C.getConfig();
    if (!cfg.sheetApi) { $('lsStatus').textContent = '구글 시트와 연결해야 쓸 수 있어요.'; return; }
    try {
      $('lsStatus').textContent = '라인시트 읽는 중…';
      const sy = await C.sheetRenamesAll(cfg, season);
      const items = await C.sheetLineSheet(cfg, true, season);
      if (!items || items.nosheet || !items.length) { $('lsStatus').textContent = season + ' 라인시트를 읽지 못했어요.'; return; }
      const valid = new Set(items.map((i) => C.normName(i.name + '_' + i.color)));
      let n = 0;
      if (sy && sy.renames && sy.renames.length) {
        $('lsStatus').textContent = '보드 제품명 맞추는 중…';
        n = await C.applyRenames(sy.renames, cfg, valid);
        if (n) broadcastChanged();
      }
      const ids = Object.entries(cfg.frames).filter(([, v]) => (v.kind === 'clothes' || v.kind === 'acc') && v.season === season).map(([id]) => id);
      const msg = ['제품명·컬러명 ' + n + '개 변경'];
      for (const id of ids) {
        $('lsStatus').textContent = '라인시트 순서로 정렬 중…';
        const r = await C.sortByLineSheet(await C.api.getById(id), items, cfg);
        if (!(r.matched + r.unmatched)) continue;
        if (r.sections) msg.push('카테고리 ' + r.sections + '개 안에서 라인시트 순서로 정렬 (자리를 옮긴 제품 ' + r.moved + '개)');
        else if (r.skipped) msg.push('제품 ' + (r.matched + r.unmatched) + '개 중 라인시트에 있는 게 ' + r.matched + '개뿐이라 정렬하지 않았어요');
        else msg.push('제품 ' + r.matched + '개를 라인시트 순서로 정렬 (자리를 옮긴 제품 ' + r.moved + '개)');
        if (r.grouped) msg.push('참고용 칸을 제품과 묶은 것 ' + r.grouped + '개');
        if (!r.skipped && r.unmatchedNames && r.unmatchedNames.length) msg.push('라인시트에 없어서 그대로 둔 제품 ' + r.unmatchedNames.length + '개: ' + r.unmatchedNames.slice(0, 8).join(', ') + (r.unmatchedNames.length > 8 ? ' …' : ''));
        if (r.failed && r.failed.length) msg.push('옮기지 못한 제품 ' + r.failed.length + '개: ' + r.failed.slice(0, 5).join(', ') + ' (다른 사람이 잡고 있거나 방금 지워졌을 수 있어요. 한 번 더 눌러 주세요)');
      }
      if (!ids.length) msg.push(season + ' NEW 시즌 보드가 없어 정렬은 하지 않았어요');
      $('lsStatus').textContent = msg.join(' / ');
    } catch (e) { console.error(e); $('lsStatus').textContent = '오류: ' + (e && e.message ? e.message : e); }
  }

  async function lsGray() {
    cfg = await C.getConfig();
    if (!cfg.sheetApi) { $('lsStatus').textContent = '구글 시트와 연결해야 회색 처리를 할 수 있어요.'; return; }
    try {
      $('lsStatus').textContent = lastIndex ? '착장안 확인 중…' : '시즌 보드 제품 목록 만드는 중… (처음 한 번만 30초~1분)';
      if (!lastIndex) lastIndex = await C.buildIndex(cfg);
      const images = [];
      for (const s of C.outfitSeasons(cfg)) images.push(...(await C.audit(cfg, lastIndex, s)).scan.images);
      $('lsStatus').textContent = '구글 시트에 반영 중…';
      const r = await C.sheetMarkUsed(cfg, lastIndex, images, true);
      $('lsStatus').textContent = '컨텐츠 파트 탭: 새로 회색 처리 ' + (r.grayed || 0) + '개 · 회색 걷기 ' + (r.restored || 0) + '개 (지금 회색 ' + (r.total || 0) + '개)' +
        (r.notFound && r.notFound.length ? ' · 시트에서 못 찾은 제품 ' + r.notFound.length + '개' : '');
    } catch (e) { console.error(e); $('lsStatus').textContent = '오류: ' + (e && e.message ? e.message : e); }
  }
  async function lsSave() {
    const season = curSeason();
    if (!season) { $('lsStatus').textContent = '시즌을 27SP처럼 입력해 주세요.'; return; }
    const items = C.parseLineSheet($('lsText').value);
    if (!items.length) { $('lsStatus').textContent = '제품명·컬러 열을 찾지 못했어요. 머리글(Name, Color)까지 같이 복사해 주세요.'; return; }
    cfg = await C.getConfig();
    cfg.linesheets = cfg.linesheets || {};
    cfg.linesheets[season] = { at: Date.now(), items };
    await C.saveConfig(cfg);
    broadcastChanged();
    $('lsText').value = '';
    $('lsStatus').textContent = season + ' 라인시트 ' + items.length + '개를 저장했어요. (첫 제품: ' + items[0].name + ' ' + items[0].color + ')';
    await lsInfo();
  }
  async function lsSort() {
    const season = curSeason();
    if (!season) { $('lsStatus').textContent = '시즌을 27SP처럼 입력해 주세요.'; return; }
    cfg = await C.getConfig();
    const items = await C.lineSheetFor(cfg, season);
    if (!items) { $('lsStatus').textContent = season + ' 라인시트가 없어요.'; return; }
    const ids = Object.entries(cfg.frames).filter(([, v]) => (v.kind === 'clothes' || v.kind === 'acc') && v.season === season).map(([id]) => id);
    if (!ids.length) { $('lsStatus').textContent = season + ' NEW 시즌 보드가 없어요. 프레임 제목을 "' + season + ' 의류"처럼 달아 주세요.'; return; }
    let msg = [];
    for (const id of ids) {
      $('lsStatus').textContent = '정렬 중…';
      const r = await C.sortByLineSheet(await C.api.getById(id), items, cfg);
      if (r.sections) { msg.push('카테고리 ' + r.sections + '개 안에서 라인시트 순서로 정렬 (자리를 옮긴 제품 ' + r.moved + '개)'); continue; }
      if (r.skipped) { msg.push('제품 ' + (r.matched + r.unmatched) + '개 중 라인시트에 있는 게 ' + r.matched + '개뿐이라 정렬하지 않았어요 (다른 시즌 보드 같아요)'); continue; }
      msg.push('제품 ' + (r.matched + r.unmatched) + '개 중 ' + r.matched + '개 라인시트 순서' + (r.unmatched ? ', 라인시트에 없는 ' + r.unmatched + '개는 그대로 둠' : ''));
    }
    $('lsStatus').textContent = msg.join(' / ');
  }

  // ---------- 시즌 보드 정리 ----------
  const T = window.OutfitTidy;
  function tidyStatus(m) { $('tidyStatus').textContent = m || ''; }
  function tidyOpts() {
    return { box: $('useBox').checked ? currentBox() : null };
  }
  function currentBox() {
    return { w: Number($('boxW').value) || T.DEFAULT_BOX.w, h: Number($('boxH').value) || T.DEFAULT_BOX.h };
  }
  async function selectedFrames() {
    const sel = (await miro.board.getSelection()).filter((i) => i.type === 'frame');
    if (!sel.length) miro.board.notifications.showError('보드에서 시즌 보드(프레임)를 먼저 선택해 주세요.');
    return sel;
  }
  function capName(p) { return p.caption ? C.strip(p.caption.content) : '(캡션 없는 사진)'; }

  async function runInspect(frames) {
    const opts = tidyOpts();
    let html = '';
    for (const f of frames) {
      tidyStatus('검사 중: ' + (await frameLabel(f)));
      const r = await T.inspect(f, opts);
      const med = T.median(r.prods.map((p) => p.img.height));
      html += '<h2>' + esc(await frameLabel(f)) + ' <span class="muted">제품 ' + r.total + '개 · 사진 높이 중간값 ' + Math.round(med) + '</span></h2>';
      html += '<details><summary>글씨 형식 다름 (제품명·특이사항) <span class="count">' + r.captionFmt.length + '</span></summary><ul>' +
        r.captionFmt.map((c) => itemRow(capName(c.p) + ' (' + c.issues.join(', ') + ')', c.p.img.id)).join('') + '</ul></details>';
      html += '<details><summary>그룹 문제 <span class="count">' + r.grouping.length + '</span></summary><ul>' +
        r.grouping.map((g) => itemRow(capName(g.p) + ' (' + g.issue + ')', g.p.img.id)).join('') + '</ul></details>';
      html += '<details><summary>캡션 없는 사진 <span class="count">' + r.noCaption.length + '</span></summary><ul>' +
        r.noCaption.map((p, k) => itemRow('사진 ' + (k + 1), p.img.id)).join('') + '</ul></details>';
      html += '<details><summary>🟢 위치 (오른쪽 위로 옮길 것) <span class="count">' + r.green.length + '</span></summary><ul>' +
        r.green.map((p) => itemRow(capName(p), p.img.id)).join('') + '</ul></details>';
      if (opts.box) html += '<details><summary>틀 크기와 다른 사진 <span class="count">' + r.size.length + '</span></summary><ul>' +
        r.size.map((p) => itemRow(capName(p) + ' (' + Math.round(p.img.height) + ')', p.img.id)).join('') + '</ul></details>';
    }
    $('tidyResults').innerHTML = html;
    tidyStatus('검사 완료');
  }

  async function runTidy(frames) {
    const opts = tidyOpts();
    let html = '';
    for (const f of frames) {
      const label = await frameLabel(f);
      const r = await T.tidy(f, opts, (d, t) => tidyStatus('정리 중: ' + label + ' ' + d + ' / ' + t));
      html += '<h2>' + esc(label) + '</h2><p class="muted">제품 ' + r.total + '개 중 ' + r.changed + '개를 정리했어요.' +
        (r.box ? ' (사진 틀 ' + r.box.w + ' × ' + r.box.h + ')' : '') + '</p>';
      if (r.sizeSkipped.length) html += '<details><summary>옆 사진과 겹쳐서 크기를 그대로 둔 사진 <span class="count">' + r.sizeSkipped.length + '</span></summary><ul>' +
        r.sizeSkipped.map((p) => itemRow(capName(p) + ' (' + Math.round(p.img.height) + ')', p.img.id)).join('') + '</ul></details>';
      if (r.skipped.length) html += '<details open><summary>정리하지 못한 제품 <span class="count">' + r.skipped.length + '</span></summary><ul>' +
        r.skipped.map((s) => itemRow(capName(s.p) + ' — ' + s.why, s.p.img.id)).join('') + '</ul></details>';
      if (r.noCaption.length) html += '<details><summary>캡션 없는 사진 <span class="count">' + r.noCaption.length + '</span></summary><ul>' +
        r.noCaption.map((p, k) => itemRow('사진 ' + (k + 1), p.img.id)).join('') + '</ul></details>';
    }
    $('tidyResults').innerHTML = html;
    tidyStatus('정리 완료');
    broadcastChanged();
  }

  // 시즌 보드를 고르고 한 번 누르면: 사진 크기 · 제품명 글꼴/크기 · 특이사항 글씨 · 🟢 위치 · 그룹 · (NEW 시즌 보드는) 라인시트 순 정렬까지
  async function framesFromSelection() {
    const sel = await miro.board.getSelection();
    const ids = new Set(sel.filter((i) => i.type === 'frame').map((i) => i.id));
    for (const i of sel) if (i.type !== 'frame' && i.parentId) ids.add(i.parentId); // 보드 안의 사진을 골라도 그 보드로 봐요
    const frames = [];
    for (const id of ids) { const f = await C.api.getById(id).catch(() => null); if (f && f.type === 'frame') frames.push(f); }
    return frames;
  }
  async function runAll() {
    const st = (m) => { $('allStatus').textContent = m || ''; };
    try {
      cfg = await C.getConfig();
      const frames = await framesFromSelection();
      if (!frames.length) { st('정리할 보드(시즌 보드나 착장안 흰 보드)를 먼저 클릭해서 선택해 주세요. 보드 안의 제품을 하나 눌러도 돼요.'); return; }
      const box = cfg.productBox || T.DEFAULT_BOX;
      let html = '';
      let anyOutfit = false;
      for (const f0 of frames) {
        const label = await frameLabel(f0);
        const fc = cfg.frames[f0.id];
        if (fc && fc.kind === 'outfit') {
          // 착장안: 사진 크기·제품명 글씨를 맞추고, 제품을 칸 가운데로 옮긴 뒤, ⭐·이전시즌 태그·제품명·회색 표시를 다시 맞춰요.
          // 미로 요청 한도(1분 10만)에 걸리면 잠깐 기다렸다가 이어서 해요. (이미 맞춘 제품은 다시 해도 그대로예요)
          const patient = async (fn) => {
            for (let n = 0; ; n++) {
              try { return await fn(); } catch (e) {
                if (n >= 5 || !/rate limit/i.test(String(e && e.message))) throw e;
                for (let s = 30; s > 0; s -= 5) { st(label + ' · 미로 요청 한도 때문에 잠깐 기다리는 중… ' + s + '초'); await new Promise((r2) => setTimeout(r2, 5000)); }
              }
            }
          };
          const r = await patient(() => T.tidy(f0, { box, outfit: true, maxCaptionW: Math.round((cfg.colWidth || 635) * 0.96) }, (d, t) => st(label + ' · 크기·글씨 맞추는 중 ' + d + ' / ' + t)));
          C.resetGrid(f0.id);
          const imgs = await patient(async () => (await C.api.get({ id: (await C.api.getById(f0.id)).childrenIds })).filter((k) => k.type === 'image' && k.x != null));
          let snapped = 0, k = 0;
          for (const im of imgs) {
            st(label + ' · 칸 가운데로 맞추는 중 ' + (++k) + ' / ' + imgs.length);
            try { if (await patient(async () => C.snapToCell(await C.api.getById(im.id), cfg))) snapped++; } catch (e) { /* 다른 사람이 잡고 있는 제품은 건너뛰어요 */ }
          }
          anyOutfit = true;
          html += '<h3>' + esc(label) + '</h3><p class="muted">제품 ' + imgs.length + '개 · 크기·글씨를 맞춘 제품 ' + r.changed + '개 · 칸 가운데로 옮긴 제품 ' + snapped + '개<br>⭐ · 이전시즌 태그 · 제품명 · 회색 표시는 이어서 맞추는 중이에요. 끝나면 알림이 떠요. (1~3분)</p>';
          if (r.noCaption.length) html += '<details><summary>제품명이 없는 사진 <span class="count">' + r.noCaption.length + '</span></summary><ul>' +
            r.noCaption.map((q, n) => itemRow('사진 ' + (n + 1), q.img.id)).join('') + '</ul></details>';
          continue;
        }
        const lines = [];
        // 1) 규격: 사진 크기, 제품명 글꼴·크기, 특이사항 글씨, 🟢, 그룹
        let r = await T.tidy(f0, { box }, (d, t) => st(label + ' · 크기·글씨·그룹 맞추는 중 ' + d + ' / ' + t));
        let changed = r.changed;
        // 2) 라인시트 순 정렬 (그 시즌의 NEW 의류·ACC 보드만)
        let sorted = null;
        if (fc && (fc.kind === 'clothes' || fc.kind === 'acc') && fc.season) {
          const items = await C.lineSheetFor(cfg, fc.season);
          if (items) {
            st(label + ' · 라인시트 순서로 정렬 중…');
            sorted = await C.sortByLineSheet(await C.api.getById(f0.id), items, cfg);
            // 정렬로 간격이 넓어졌으니, 옆 사진과 겹칠까 봐 크기를 못 맞췄던 사진을 다시 맞춰요.
            if (!sorted.skipped && r.sizeSkipped.length) {
              const r2 = await T.tidy(await C.api.getById(f0.id), { box }, (d, t) => st(label + ' · 남은 사진 크기 맞추는 중 ' + d + ' / ' + t));
              changed += r2.changed; r = Object.assign(r2, { total: r.total });
            }
          } else lines.push('라인시트가 연결돼 있지 않아 정렬은 하지 않았어요.');
        } else lines.push('라인시트 정렬은 이번 시즌 NEW 의류·ACC 보드(제목 예: <code>27SP 의류</code>)에서만 해요.');
        if (sorted) {
          lines.push(sorted.skipped
            ? '제품 ' + (sorted.matched + sorted.unmatched) + '개 중 라인시트에 있는 게 ' + sorted.matched + '개뿐이라 정렬하지 않았어요.'
            : sorted.sections ? '카테고리 ' + sorted.sections + '개의 배치는 그대로 두고, 그 안에서 라인시트 순서로 정렬했어요 (자리를 옮긴 제품 ' + sorted.moved + '개)'
            : '라인시트 순서로 정렬: ' + sorted.matched + '개' + (sorted.unmatched ? ', 라인시트에 없는 ' + sorted.unmatched + '개는 그대로 둠' : ''));
        }
        html += '<h3>' + esc(label) + '</h3><p class="muted">제품 ' + r.total + '개 · 크기·글씨·그룹을 맞춘 제품 ' + changed + '개 (사진 틀 ' + box.w + ' × ' + box.h + ')<br>' + lines.join('<br>') + '</p>';
        if (r.sizeSkipped.length) html += '<details><summary>옆 사진과 겹쳐서 크기를 그대로 둔 사진 <span class="count">' + r.sizeSkipped.length + '</span></summary><ul>' +
          r.sizeSkipped.map((q) => itemRow(capName(q) + ' (' + Math.round(q.img.height) + ')', q.img.id)).join('') + '</ul></details>';
        if (r.skipped.length) html += '<details open><summary>정리하지 못한 제품 <span class="count">' + r.skipped.length + '</span></summary><ul>' +
          r.skipped.map((s) => itemRow(capName(s.p) + ' — ' + s.why, s.p.img.id)).join('') + '</ul></details>';
        if (r.noCaption.length) html += '<details><summary>제품명이 없는 사진 <span class="count">' + r.noCaption.length + '</span></summary><ul>' +
          r.noCaption.map((q, k) => itemRow('사진 ' + (k + 1), q.img.id)).join('') + '</ul></details>';
      }
      $('allResults').innerHTML = html;
      st('정리 완료');
      broadcastChanged();
      if (anyOutfit) { try { new BroadcastChannel('outfit-star-helper').postMessage('force-apply'); } catch (e) { /* 무시 */ } }
    } catch (e) {
      console.error(e);
      const msg = e && e.message ? e.message : String(e);
      st(/locking item/i.test(msg) ? '다른 사람이 이 보드의 제품을 선택하고 있어서 멈췄어요. 선택이 풀린 뒤 다시 눌러 주세요.' : '오류: ' + msg);
    }
  }

  async function runNormalize(frames) {
    const box = currentBox();
    let html = '';
    const grown = [];
    for (const f of frames) {
      const label = await frameLabel(f);
      const r = await T.normalizeFrame(f, box, (step, d, t) => tidyStatus(label + ' · ' + step + ' ' + d + ' / ' + t));
      if (r.scale > 1.004) grown.push(f.id);
      html += '<h2>' + esc(label) + '</h2><p class="muted">배치 ' + Math.round(r.scale * 100) + '%로 조정 · 제품 ' +
        (r.tidy ? r.tidy.changed : 0) + '개 정리</p>';
      if (r.tidy && r.tidy.sizeSkipped.length) html += '<details><summary>옆 사진과 겹쳐서 크기를 그대로 둔 사진 <span class="count">' + r.tidy.sizeSkipped.length + '</span></summary><ul>' +
        r.tidy.sizeSkipped.map((p) => itemRow(capName(p), p.img.id)).join('') + '</ul></details>';
      if (r.tidy && r.tidy.skipped.length) html += '<details open><summary>정리하지 못한 제품 <span class="count">' + r.tidy.skipped.length + '</span></summary><ul>' +
        r.tidy.skipped.map((s) => itemRow(capName(s.p) + ' — ' + s.why, s.p.img.id)).join('') + '</ul></details>';
    }
    if (grown.length) {
      tidyStatus('겹친 보드 밀어내는 중…');
      const shifted = await T.resolveFrameOverlaps(grown, 300);
      if (shifted.size) html += '<p class="muted">겹치지 않게 다른 보드 ' + shifted.size + '개를 옮겼어요.</p>';
    }
    $('tidyResults').innerHTML = html;
    tidyStatus('규격 맞추기 완료');
    broadcastChanged();
  }

  async function init() {
    cfg = await C.getConfig();
    $('kindButtons').innerHTML = Object.entries(C.KINDS)
      .map(([k, r]) => '<button data-kind="' + k + '">' + esc(r.label) + '</button>').join('');
    $('kindButtons').onclick = (e) => { const k = e.target.getAttribute('data-kind'); if (k) assign(k); };
    $('clearKind').onclick = () => assign(null);
    $('frameList').addEventListener('toggle', (e) => {
      const d = e.target; const k = d.getAttribute && d.getAttribute('data-kind');
      if (k) { if (d.open) openKinds.add(k); else openKinds.delete(k); }
    }, true);
    $('colWidth').value = cfg.colWidth;
    $('saveCol').onclick = async () => {
      cfg.colWidth = Number($('colWidth').value) || C.DEFAULTS.colWidth;
      await C.saveConfig(cfg);
      broadcastChanged();
      miro.board.notifications.showInfo('칸 너비를 ' + cfg.colWidth + '로 저장했어요.');
    };
    $('snapToCell').checked = cfg.snapToCell;
    $('snapToCell').onchange = async () => { cfg.snapToCell = $('snapToCell').checked; await C.saveConfig(cfg); broadcastChanged(); };
    $('gridGuard').checked = cfg.gridGuard;
    $('gridGuard').onchange = async () => { cfg.gridGuard = $('gridGuard').checked; await C.saveConfig(cfg); broadcastChanged(); };
    $('notifyUnknown').checked = cfg.notifyUnknown;
    $('notifyUnknown').onchange = async () => {
      cfg.notifyUnknown = $('notifyUnknown').checked;
      await C.saveConfig(cfg);
      broadcastChanged();
    };
    $('runAudit').onclick = runAudit;
    $('pdfSel').onclick = async () => {
      const sel = (await miro.board.getSelection()).filter((i) => i.type === 'frame');
      if (!sel.length) { $('pdfStatus').textContent = '보드에서 착장안 흰 보드를 먼저 선택해 주세요.'; return; }
      await runPdf(sel, '착장안');
    };
    $('pdfSeason').onclick = async () => {
      cfg = await C.getConfig();
      const season = $('auditSeason').value;
      const ids = Object.entries(cfg.frames).filter(([, fc]) => fc.kind === 'outfit' && fc.season === season).map(([id]) => id);
      if (!ids.length) { $('pdfStatus').textContent = '착장안 보드가 지정되지 않았어요.'; return; }
      const frames = [];
      for (const id of ids) { const f = await C.api.getById(id).catch(() => null); if (f) frames.push(f); }
      await runPdf(frames, season + ' 착장안');
    };
    $('autoTidy').checked = cfg.autoTidy;
    $('autoTidy').onchange = async () => { cfg.autoTidy = $('autoTidy').checked; await C.saveConfig(cfg); broadcastChanged(); };
    const box0 = cfg.productBox || T.DEFAULT_BOX;
    $('boxW').value = box0.w; $('boxH').value = box0.h; $('useBox').checked = !!cfg.productBox;
    const saveBox = async () => {
      cfg.productBox = $('useBox').checked ? currentBox() : null;
      await C.saveConfig(cfg); broadcastChanged();
    };
    $('useBox').onchange = saveBox; $('boxW').onchange = saveBox; $('boxH').onchange = saveBox;
    $('normalizeSel').onclick = async () => { const f = await selectedFrames(); if (f.length) await runNormalize(f); };
    $('inspectSel').onclick = async () => { const f = await selectedFrames(); if (f.length) await runInspect(f); };
    $('allTidy').onclick = runAll;
    $('inspectAll').onclick = async () => {
      cfg = await C.getConfig();
      const ids = Object.entries(cfg.frames).filter(([, fc]) => fc.kind === 'clothes' || fc.kind === 'acc').map(([id]) => id);
      const frames = [];
      for (const id of ids) { const f = await C.api.getById(id).catch(() => null); if (f) frames.push(f); }
      if (!frames.length) { tidyStatus('시즌 의류·ACC 보드를 먼저 지정해 주세요.'); return; }
      await runInspect(frames);
    };
    document.body.addEventListener('click', (e) => {
      const zt = e.target.closest ? e.target.closest('[data-zoom]') : null;
      const id = zt && zt.getAttribute('data-zoom');
      if (id) zoomTo(id);
    });
    $('auditSeason').onchange = () => { renderStatus(); lsInfo(); };
    $('lsSave').onclick = lsSave;
    $('lsGray').onclick = lsGray;
    $('lsSync').onclick = lsSync;
    $('forceApply').onclick = () => { try { new BroadcastChannel('outfit-star-helper').postMessage('force-apply'); } catch (e) { /* 무시 */ } status('보드 이름 기준으로 맞추는 중… 끝나면 알림이 떠요. (1~3분)'); };
    $('sheetSave').onclick = () => sheetSave(false);
    $('sheetClear').onclick = () => sheetSave(true);
    $('suggestSel').onclick = () => suggestSelected(false);
    // 착장안에서 제품 사진을 누르면 바로 그 제품으로 바꿔 보여 줘요.
    try { miro.board.ui.on('selection:update', () => suggestSelected(true)); } catch (e) { /* 무시 */ }
    $('suggestClear').onclick = () => { localStorage.removeItem('osh-suggest'); renderSuggest(); };
    window.addEventListener('storage', (e) => { if (e.key === 'osh-suggest') renderSuggest(); });
    renderSuggest();
    await renderFrames();
    renderStatus();
    lsInfo();
  }

  init();
})();
