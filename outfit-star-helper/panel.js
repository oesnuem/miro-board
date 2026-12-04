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
    try {
      const kids = await C.api.get({ id: f.childrenIds.slice(0, 400) });
      const texts = kids.filter((k) => k.type === 'text' && C.strip(k.content) && !C.strip(k.content).startsWith('&#'))
        .sort((a, b) => ((b.style && b.style.fontSize) || 0) - ((a.style && a.style.fontSize) || 0));
      if (texts[0]) return C.strip(texts[0].content).slice(0, 30);
    } catch (e) { /* 무시 */ }
    return '제목 없는 프레임';
  }

  // ---------- 보드 지정: 보드의 모든 프레임을 표로 보여 주고 종류·시즌을 고릅니다 ----------
  let frameRows = [];          // [{ f, name, images, grid }]
  let suggestions = {};        // id -> { kind, season }

  // kidsByFrame: 프레임 id -> 그 안의 글씨·도형·사진 (보드 전체를 세 번만 조회해서 나눠 담아요)
  function describeFrame(f, kids) {
    const images = kids.filter((k) => k.type === 'image').length;
    const tall = kids.filter((k) => k.type === 'shape' && k.height > f.height * 0.5 && k.width < f.width * 0.5).length;
    const texts = kids.filter((k) => k.type === 'text' && C.strip(k.content) && !/^&#/.test(C.strip(k.content)))
      .sort((a, b) => ((b.style && b.style.fontSize) || 0) - ((a.style && a.style.fontSize) || 0));
    // 이름은 시즌 글씨(26WI 등) → 보드 이름 글씨(캐리재촬영·기본 티셔츠·이전 시즌 의류) → 가장 큰 글씨 순으로 골라요.
    const clean = (t) => C.strip(t.content).replace(/&[^;]+;/g, '').trim();
    const pick = texts.find((t) => C.parseSeason(clean(t)) && clean(t).length <= 12)
      || texts.find((t) => /캐리\s*재촬영|기본\s*티셔츠|이전\s*시즌|ACC/i.test(clean(t)))
      || texts[0];
    const head = f.title || (pick ? clean(pick).slice(0, 24) : '');
    return { f, head, images, grid: tall >= 5, texts: texts.slice(0, 8).map((t) => C.strip(t.content)) };
  }

  function rowName(r, idx) {
    if (r.head) return r.head + (r.images ? ' · 사진 ' + r.images : '');
    if (r.grid) return '착장 보드 ' + idx;
    return '제목 없음 · 사진 ' + r.images;
  }

  // 큰 글씨로 종류를 추측합니다. 확실하지 않으면 비워 둡니다.
  async function suggestFor(r, rowsSorted) {
    const all = r.texts.join(' ');
    if (/캐리\s*재촬영/.test(all)) return { kind: 'carry', season: null };
    if (/기본\s*티셔츠|이전\s*시즌/.test(all)) return { kind: 'prev', season: null };
    if (r.grid) {
      // 같은 줄(같은 높이)에 있는 착장 보드 중 시즌을 아는 것을 따르고, 없으면 보드 위쪽 제목에서 읽어요.
      const same = rowsSorted.filter((o) => o.grid && Math.abs(o.f.y - r.f.y) < 50);
      for (const o of same) { const c = cfg.frames[o.f.id]; if (c && c.kind === 'outfit' && c.season) return { kind: 'outfit', season: c.season }; }
      const left = Math.min(...same.map((o) => o.f.x - o.f.width / 2));
      const top = r.f.y - r.f.height / 2;
      const near = (await C.api.get({ type: 'text' })).filter((t) => !t.parentId && t.y < top && t.y > top - 2500
        && t.x > left - 1000 && t.x < left + 20000 && C.parseSeason(C.strip(t.content)));
      return { kind: 'outfit', season: near.length ? C.parseSeason(C.strip(near[0].content)).code : null };
    }
    const season = await C.detectSeason(r.f);
    if (season && r.images >= 5) return { kind: /ACC/i.test(all) ? 'acc' : 'clothes', season };
    return null;
  }

  // 종류 고르기: 누르면 바로 아래에 종류 버튼이 펼쳐져요.
  const kindButton = (cur) => '<button class="kbtn' + (cur ? '' : ' empty') + '" data-k>' + esc(cur ? C.KINDS[cur].label : '지정 안 함') + ' ▾</button>';
  const kindMenu = (id, cur) => '<tr class="kmenu" data-menu-for="' + id + '"><td colspan="4">'
    + Object.entries(C.KINDS).map(([k, v]) => '<button class="chip' + (k === cur ? ' on' : '') + '" data-pick="' + k + '">' + esc(v.label) + '</button>').join('')
    + '<button class="chip none" data-pick="">지정 안 함</button></td></tr>';

  async function loadFrames() {
    $('frameTable').textContent = '프레임 불러오는 중…';
    const frames = await C.api.get({ type: 'frame' });
    const kidsByFrame = {};
    for (const type of ['text', 'shape', 'image']) {
      $('frameTable').textContent = '프레임 불러오는 중… (' + type + ')';
      for (const it of await C.api.get({ type })) if (it.parentId) (kidsByFrame[it.parentId] = kidsByFrame[it.parentId] || []).push(it);
    }
    frameRows = frames.map((f) => describeFrame(f, kidsByFrame[f.id] || []));
    frameRows.sort((a, b) => (a.f.y - a.f.height / 2) - (b.f.y - b.f.height / 2) || (a.f.x - b.f.x));
    // 지정된 프레임 중 지워진 것은 설정에서도 정리
    const live = new Set(frames.map((f) => f.id));
    let removed = 0;
    for (const id of Object.keys(cfg.frames)) if (!live.has(id)) { delete cfg.frames[id]; removed++; }
    if (removed) { await C.saveConfig(cfg); broadcastChanged(); }
    renderFrames();
  }

  function renderFrames() {
    let gridNo = 0;
    const named = frameRows.map((r) => ({ r, name: rowName(r, r.grid ? ++gridNo : 0) }));
    const order = Object.keys(C.KINDS);
    const groups = [...order.map((k) => [k, C.KINDS[k].label]), ['', '지정 안 된 프레임']];
    let html = '<table class="ftable">';
    for (const [k, title] of groups) {
      const rows = named.filter(({ r }) => ((cfg.frames[r.f.id] || {}).kind || '') === k);
      if (!rows.length) continue;
      html += '<tr class="group"><td colspan="4">' + esc(title) + ' <span class="count">' + rows.length + '</span></td></tr>';
      for (const { r, name } of rows) {
        const c = cfg.frames[r.f.id] || {};
        const sug = !c.kind && suggestions[r.f.id];
        const kind = c.kind || (sug ? sug.kind : '');
        const season = c.season || (sug ? sug.season || '' : '');
        const needs = kind && C.KINDS[kind].needsSeason;
        html += '<tr data-id="' + r.f.id + '" data-kind="' + kind + '"><td class="fname">' + esc(name) + (sug ? ' <span class="hint">추천</span>' : '') + '</td>'
          + '<td style="width:100px">' + kindButton(kind) + '</td>'
          + '<td style="width:64px">' + (needs ? '<input type="text" data-s value="' + esc(season) + '" placeholder="시즌" />' : '') + '</td>'
          + '<td style="width:28px"><a data-zoom="' + r.f.id + '">보기</a></td></tr>';
      }
    }
    html += '</table>';
    if (Object.keys(suggestions).length) html += '<div class="row"><button class="primary" id="saveSuggest">추천대로 저장</button></div>';
    $('frameTable').innerHTML = html;
    $('kindLegend').innerHTML = Object.values(C.KINDS).map((v) => '<b>' + esc(v.label) + '</b><span>' + esc(v.rule) + '</span>').join('');
    if ($('saveSuggest')) $('saveSuggest').onclick = saveSuggestions;
    renderSeasonSelect();
  }

  async function saveRow(tr) {
    const id = tr.getAttribute('data-id');
    const kind = tr.getAttribute('data-kind') || '';
    const sIn = tr.querySelector('[data-s]');
    delete suggestions[id];
    if (!kind) { delete cfg.frames[id]; }
    else if (C.KINDS[kind].needsSeason) {
      const typed = sIn ? sIn.value.trim() : '';
      let season = typed ? C.parseSeason(typed) : null;
      if (typed && !season) { miro.board.notifications.showError('시즌은 26WI, 27SP처럼 입력해 주세요.'); return; }
      let code = season ? season.code : await C.detectSeason(await C.api.getById(id));
      if (!code) {
        cfg.frames[id] = { kind, season: null };
        await C.saveConfig(cfg); broadcastChanged(); renderFrames();
        miro.board.notifications.showError('시즌을 못 읽었어요. 시즌 칸에 직접 적어 주세요.');
        return;
      }
      cfg.frames[id] = { kind, season: code };
    } else cfg.frames[id] = { kind, season: null };
    await C.saveConfig(cfg);
    broadcastChanged();
    renderFrames();
  }

  async function suggestAll() {
    $('suggestKinds').disabled = true;
    suggestions = {};
    for (const r of frameRows) {
      if (cfg.frames[r.f.id]) continue;
      const s = await suggestFor(r, frameRows).catch(() => null);
      if (s) suggestions[r.f.id] = s;
    }
    $('suggestKinds').disabled = false;
    const n = Object.keys(suggestions).length;
    miro.board.notifications.showInfo(n ? n + '개 프레임에 추천을 채웠어요. 확인 후 "추천대로 저장"을 누르세요.' : '추천할 수 있는 프레임이 없어요.');
    renderFrames();
  }

  async function saveSuggestions() {
    for (const [id, s] of Object.entries(suggestions)) {
      if (C.KINDS[s.kind].needsSeason && !s.season) continue;
      cfg.frames[id] = { kind: s.kind, season: s.season || null };
      delete suggestions[id];
    }
    await C.saveConfig(cfg);
    broadcastChanged();
    renderFrames();
    if (Object.keys(suggestions).length) miro.board.notifications.showError('시즌을 못 찾은 프레임은 저장하지 않았어요. 시즌을 적어 주세요.');
  }

  function renderSeasonSelect() {
    const seasons = C.outfitSeasons(cfg);
    const cur = $('auditSeason').value;
    $('auditSeason').innerHTML = seasons.map((s) => '<option' + (s === cur ? ' selected' : '') + '>' + esc(s) + '</option>').join('');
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
    for (const id of need) names.set(id, (await C.nameOf(id)) || '이름 없는 제품');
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

    html += '<h2>이전시즌 태그 누락 <span class="count">' + res.missingTag.length + '</span></h2>';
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

    $('results').innerHTML = html;
    if ($('fixStars')) $('fixStars').onclick = () => fix('missingStar', C.addStar, '별표');
    if ($('fixTags')) $('fixTags').onclick = () => fix('missingTag', C.addPrevTag, '이전시즌 태그');
    if ($('fixCaps')) $('fixCaps').onclick = () => fix('missingCaption', C.addCaption, '제품명');
    status('검수 완료');
  }

  const progress = (label, d, t) => status(label + ' ' + d + ' / ' + t);

  async function runAudit() {
    $('runAudit').disabled = true;
    try {
      cfg = await C.getConfig();
      const season = $('auditSeason').value;
      if (!season) { status('착장안 프레임을 먼저 지정해 주세요.'); return; }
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
      html += '<details><summary>캡션 형식 다름 <span class="count">' + r.captionFmt.length + '</span></summary><ul>' +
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
    $('frameTable').addEventListener('change', (e) => {
      const tr = e.target.closest('tr[data-id]');
      if (tr && e.target.matches('[data-s]')) saveRow(tr);
    });
    $('frameTable').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-k]');
      if (btn) {
        const tr = btn.closest('tr[data-id]');
        const id = tr.getAttribute('data-id');
        const open = $('frameTable').querySelector('tr.kmenu');
        const wasMine = open && open.getAttribute('data-menu-for') === id;
        if (open) open.remove();
        if (!wasMine) tr.insertAdjacentHTML('afterend', kindMenu(id, tr.getAttribute('data-kind')));
        return;
      }
      const pick = e.target.closest('[data-pick]');
      if (pick) {
        const menu = pick.closest('tr.kmenu');
        const tr = $('frameTable').querySelector('tr[data-id="' + menu.getAttribute('data-menu-for') + '"]');
        menu.remove();
        tr.setAttribute('data-kind', pick.getAttribute('data-pick'));
        saveRow(tr); // 시즌이 필요한 종류는 프레임 안 큰 글씨에서 시즌을 먼저 읽어요. 못 읽으면 시즌 칸이 비어 있게 표시돼요.
      }
    });
    $('suggestKinds').onclick = suggestAll;
    $('reloadFrames').onclick = loadFrames;
    $('colWidth').value = cfg.colWidth;
    $('saveCol').onclick = async () => {
      cfg.colWidth = Number($('colWidth').value) || C.DEFAULTS.colWidth;
      await C.saveConfig(cfg);
      broadcastChanged();
      miro.board.notifications.showInfo('칸 너비를 ' + cfg.colWidth + '로 저장했어요.');
    };
    $('snapToCell').checked = cfg.snapToCell;
    $('snapToCell').onchange = async () => { cfg.snapToCell = $('snapToCell').checked; await C.saveConfig(cfg); broadcastChanged(); };
    $('notifyUnknown').checked = cfg.notifyUnknown;
    $('notifyUnknown').onchange = async () => {
      cfg.notifyUnknown = $('notifyUnknown').checked;
      await C.saveConfig(cfg);
      broadcastChanged();
    };
    $('runAudit').onclick = runAudit;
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
    $('tidySel').onclick = async () => { const f = await selectedFrames(); if (f.length) await runTidy(f); };
    $('inspectAll').onclick = async () => {
      cfg = await C.getConfig();
      const ids = Object.entries(cfg.frames).filter(([, fc]) => fc.kind === 'clothes' || fc.kind === 'acc').map(([id]) => id);
      const frames = [];
      for (const id of ids) { const f = await C.api.getById(id).catch(() => null); if (f) frames.push(f); }
      if (!frames.length) { tidyStatus('시즌 의류·ACC 보드를 먼저 지정해 주세요.'); return; }
      await runInspect(frames);
    };
    document.body.addEventListener('click', (e) => {
      const id = e.target.getAttribute && e.target.getAttribute('data-zoom');
      if (id) zoomTo(id);
    });
    await loadFrames();
  }

  init();
})();
