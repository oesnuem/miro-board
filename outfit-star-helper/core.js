/*
 * 착장안 별표 도우미 - 공통 로직
 * headless(index.html)와 패널(panel.html)이 함께 사용합니다.
 *
 * 핵심 아이디어
 *  - 사진은 "이미지 지문"(미로가 만드는 미리보기 이미지의 SHA-256)으로 구분합니다.
 *    복사/붙여넣기한 사진은 원본과 지문이 같아서, 캡션이 없어도 출처 보드를 찾을 수 있습니다.
 *  - 프레임마다 종류와 시즌을 지정합니다: 착장안 / 시즌 의류 / 시즌 ACC / 캐리재촬영 / 이전시즌 의류 / 기존 ACC
 *  - 판단은 항상 "그 착장안의 시즌" 기준입니다.
 *      같은 시즌 의류·ACC → ⭐ / 이전 시즌 의류 → 이전시즌 / 이전 시즌 ACC → 표시 없음 / 캐리재촬영 → 항상 ⭐
 *  - 착장 순서 = 착장안 프레임 왼쪽→오른쪽, 프레임 안에서는 칸(열) 왼쪽→오른쪽, 같은 칸이면 위→아래
 */
(function (global) {
  'use strict';

  // 프레임 종류 (패널에서 프레임마다 지정)
  // 종류 이름은 "보드 이름"만, 무엇을 다는지는 rule에 같은 형식으로 적어요.
  const KINDS = {
    outfit:  { label: '착장안',        rule: '검수·자동 표시 대상',          needsSeason: true },
    clothes: { label: 'NEW 시즌 의류',     rule: '같은 시즌 ⭐ · 이후 시즌 이전시즌', needsSeason: true },
    acc:     { label: 'NEW 시즌 ACC',      rule: '같은 시즌 ⭐ · 이후 시즌 표시 없음', needsSeason: true },
    carry:   { label: '캐리재촬영',    rule: '⭐ + 캐리재촬영 태그',                       needsSeason: false },
    prev:    { label: '이전시즌 의류', rule: '항상 이전시즌 태그',            needsSeason: false },
    exclude: { label: '기존 ACC',      rule: '표시 없음',                     needsSeason: false },
    copy:    { label: '실물 복제',     rule: '착장에 쓰면 회색 처리',          needsSeason: false },
  };
  // 착장안 시즌을 기준으로 판단한 결과
  const ROLES = {
    new:     { label: '뉴',         star: true,  priority: 5 },
    carry:   { label: '캐리재촬영', star: true,  priority: 4 },
    prev:    { label: '이전시즌',   star: false, priority: 3 },
    exclude: { label: '태그 제외',  star: false, priority: 2 },
    future:  { label: '다음 시즌',  star: false, priority: 1 },
  };

  const CONFIG_KEY = 'outfitConfig';
  const DEFAULTS = { colWidth: 635, frames: {}, notifyUnknown: true, autoTidy: true, productBox: { w: 540, h: 640 }, snapToCell: true };

  const STAR_CHAR = '⭐';
  const PREV_TAG_PLAIN = '이전시즌';
  const PREV_TAG_HTML = '<p><strong style="background-color:rgb(255,220,74)">이전시즌</strong></p>';
  const PREV_TAG_COLOR = '#2dc75c';
  // 캐리재촬영 보드의 제품을 착장안에 쓰면 이전시즌 태그와 같은 모양으로 '캐리재촬영' 태그를 달아요. (⭐도 그대로)
  const CARRY_TAG_PLAIN = '캐리재촬영';
  // 모양은 보드 범례의 '캐리 재촬영' 태그와 같게: 갈색 바탕에 크림색 글씨. (범례에서 복사해 붙인 '캐리 재촬영'도 같은 태그로 봐요)
  const CARRY_TAG_COLOR = '#fff6b6';
  const tagHtml = (plain) => '<p><strong style="background-color:rgb(155,74,8)">' + plain + '</strong></p>';
  const tagKind = (s) => { const z = String(s || '').replace(/\s/g, ''); return z === PREV_TAG_PLAIN || z === CARRY_TAG_PLAIN ? z : null; };
  const isTagText = (s) => !!tagKind(s);
  const tagOfRole = (role) => (role === 'prev' ? PREV_TAG_PLAIN : role === 'carry' ? CARRY_TAG_PLAIN : null);
  const tagWidth = (plain, fs) => fs * (String(plain).length + 0.2);

  const strip = (s) => (s || '').replace(/<[^>]+>/g, '').replace(/&nbsp;/g, ' ').trim();

  // ---------- 시즌 ----------
  // 한 해의 순서: SP → SU → RE → PF → FA → WI (WT는 WI와 같은 뜻으로 봅니다)
  const SEASONS = ['SP', 'SU', 'RE', 'PF', 'FA', 'WI'];
  const SEASON_RE = /(\d{2})\s*(SP|SU|RE|PF|FA|WI|WT)(?![A-Z])/i;
  function parseSeason(str) {
    const m = SEASON_RE.exec(String(str || '').toUpperCase());
    if (!m) return null;
    const s = m[2] === 'WT' ? 'WI' : m[2];
    return { code: m[1] + s, order: Number(m[1]) * 10 + SEASONS.indexOf(s) };
  }
  function seasonOrder(code) { const p = parseSeason(code); return p ? p.order : null; }

  // ---------- 설정 (보드에 저장, 팀원 모두 공유) ----------
  // frames: { 프레임ID: { kind, season } }
  function normalizeFrames(frames) {
    const out = {};
    for (const [id, v] of Object.entries(frames || {})) {
      if (v && typeof v === 'object' && KINDS[v.kind]) out[id] = { kind: v.kind, season: v.season || null };
    }
    return out;
  }
  // ---------- 보드 이름으로 종류·시즌 정하기 ----------
  // 프레임 제목만 보고 자동으로 정해요. 패널에서 지정하지 않아도 돼요.
  //   착장안: 제목에 '착장'이 있거나 패널에서 착장안으로 지정된 프레임. 시즌은 제목(예: 27SP)에서,
  //           제목에 시즌이 없으면 왼쪽에 있는 착장안 중 가장 가까운 것의 시즌을 따라가요.
  //   그 밖의 프레임: '실물 복제' → 실물 복제, '캐리' → 캐리재촬영, '기존'+'ACC' → 기존 ACC,
  //           '기본'·'이전' → 이전시즌 의류, 시즌+ACC → NEW 시즌 ACC, 시즌만 → NEW 시즌 의류
  function kindFromTitle(title) {
    const t = String(title || '').replace(/\s+/g, '').toUpperCase();
    if (!t) return null;
    const season = parseSeason(t);
    if (/실물복제/.test(t)) return { kind: 'copy', season: null };
    if (/착장/.test(t)) return { kind: 'outfit', season: season ? season.code : null };
    if (/캐리/.test(t)) return { kind: 'carry', season: null };
    if (/기존/.test(t) && /ACC/.test(t)) return { kind: 'exclude', season: null };
    if (/기본|이전/.test(t)) return { kind: 'prev', season: null };
    if (season && /ACC/.test(t)) return { kind: 'acc', season: season.code };
    if (season) return { kind: 'clothes', season: season.code };
    return null;
  }
  let titleCache = { at: 0, frames: null };
  async function framesWithTitles() {
    if (titleCache.frames && Date.now() - titleCache.at < 20000) return titleCache.frames;
    let frames = null;
    try { frames = await call(50, () => miro.board.get({ type: 'frame' })); }
    catch (e) {
      // 못 읽었을 때 '프레임 없음'으로 기억하면 착장안·시즌 보드가 없는 것처럼 보여요. 전에 읽은 것이 있으면 그걸 쓰고, 없으면 실패로 알려요.
      if (titleCache.frames) return titleCache.frames;
      throw e;
    }
    titleCache = { at: Date.now(), frames };
    return frames;
  }
  function applyTitles(saved, frames) {
    const out = { ...saved };
    const byId = new Map(frames.map((f) => [f.id, f]));
    // 1) 제목이 있는 프레임은 제목대로 (착장안으로 지정된 프레임은 착장안 그대로, 시즌만 제목에서)
    for (const f of frames) {
      const k = kindFromTitle(f.title);
      const cur = out[f.id];
      if (cur && cur.kind === 'outfit') {
        const sz = parseSeason(f.title);
        if (sz) out[f.id] = { kind: 'outfit', season: sz.code, fromTitle: true, saved: saved[f.id] };
        continue;
      }
      if (k) {
        if (k.kind === 'outfit' && !k.season && cur && cur.kind === 'outfit') continue;
        out[f.id] = { kind: k.kind, season: k.season, fromTitle: true, saved: saved[f.id] };
      }
    }
    // 2) 시즌 제목이 없는 착장안은 같은 줄 왼쪽의 가장 가까운 '제목 있는 착장안' 시즌을 따라가요.
    const outfits = Object.entries(out).filter(([id, v]) => v.kind === 'outfit' && byId.has(id)).map(([id, v]) => ({ id, v, f: byId.get(id) }));
    for (const o of outfits) {
      if (o.v.fromTitle) continue;
      const left = outfits.filter((p) => p.v.fromTitle && p.v.season && Math.abs(p.f.y - o.f.y) < o.f.height * 0.5 && p.f.x < o.f.x).sort((a, b) => b.f.x - a.f.x)[0];
      if (left) out[o.id] = { kind: 'outfit', season: left.v.season, inherited: true, saved: saved[o.id] };
    }
    return out;
  }

  async function getConfig() {
    // 보드를 막 열었을 때는 요청 한도에 걸려 설정을 못 읽을 수 있어요. 빈 설정으로 착각하지 않게 몇 번 다시 읽고, 끝내 못 읽으면 실패로 알려요.
    const wait = (ms) => new Promise((r) => setTimeout(r, ms));
    let c = null, err = null;
    for (const d of [0, 2000, 4000, 8000, 16000, 30000]) {
      if (d) await wait(d);
      try { c = await miro.board.getAppData(CONFIG_KEY); err = null; break; } catch (e) { err = e; }
    }
    if (err) throw err;
    c = c || {};
    let frames = normalizeFrames(c.frames);
    let titled = null;
    for (const d of [0, 2000, 4000, 8000, 16000, 30000]) {
      if (d) await wait(d);
      try { titled = applyTitles(frames, await framesWithTitles()); err = null; break; } catch (e) { err = e; }
    }
    if (err) throw err;
    frames = titled;
    return { colWidth: Number(c.colWidth) || DEFAULTS.colWidth, frames, notifyUnknown: c.notifyUnknown !== false,
      linesheets: c.linesheets || {}, lastAutoApply: c.lastAutoApply || 0, sheetApi: c.sheetApi || '', lastRenameAt: c.lastRenameAt || 0,
      autoTidy: c.autoTidy !== false,
      productBox: c.productBox === null ? null : (c.productBox && c.productBox.w && c.productBox.h ? { w: Number(c.productBox.w), h: Number(c.productBox.h) } : DEFAULTS.productBox),
      snapToCell: c.snapToCell !== false, gridGuard: c.gridGuard !== false };
  }
  async function saveConfig(cfg) {
    titleCache.at = 0;
    const frames = {};
    for (const [id, v] of Object.entries(cfg.frames)) {
      const keep = (v.fromTitle || v.inherited) ? v.saved : v; // 제목으로 정해진 건 저장하지 않고, 원래 저장돼 있던 지정만 남겨요
      if (keep && KINDS[keep.kind]) frames[id] = { kind: keep.kind, season: keep.season || null };
    }
    await miro.board.setAppData(CONFIG_KEY, { colWidth: cfg.colWidth, frames, notifyUnknown: cfg.notifyUnknown !== false,
      linesheets: cfg.linesheets || {}, lastAutoApply: cfg.lastAutoApply || 0, sheetApi: cfg.sheetApi || '', lastRenameAt: cfg.lastRenameAt || 0,
      autoTidy: cfg.autoTidy !== false, productBox: cfg.productBox || null, snapToCell: cfg.snapToCell !== false, gridGuard: cfg.gridGuard !== false });
  }
  // 착장안으로 지정된 시즌 목록 (최신 시즌이 먼저)
  function outfitSeasons(cfg) {
    const set = new Set(Object.values(cfg.frames).filter((f) => f.kind === 'outfit' && f.season).map((f) => f.season));
    return [...set].sort((a, b) => seasonOrder(b) - seasonOrder(a));
  }

  // ---------- 요청량 조절 ----------
  // 미로 Web SDK는 사용자 세션당 1분에 100,000 크레딧까지 쓸 수 있어요(일반 호출 50, 이미지 작업은 더 비쌈).
  // 패널과 백그라운드가 같은 한도를 나눠 쓰므로 여유 있게 60,000으로 제한하고,
  // 그래도 한도에 걸리면 20초 쉬었다가 다시 시도합니다.
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  // 한도는 1분 100,000 · 1시간 1,000,000 크레딧이에요. 둘 다 여유를 두고 지킵니다.
  const RL = { minute: 80000, hour: 900000, log: [], waited: 0, hits: 0, hitMs: 0, lastErr: '' };
  async function spend(cost) {
    for (;;) {
      const now = Date.now();
      RL.log = RL.log.filter((e) => now - e.t < 3600000);
      const lastMin = RL.log.filter((e) => now - e.t < 60000);
      const usedMin = lastMin.reduce((s, e) => s + e.c, 0);
      const usedHour = RL.log.reduce((s, e) => s + e.c, 0);
      if (usedMin + cost <= RL.minute && usedHour + cost <= RL.hour) { RL.log.push({ t: now, c: cost }); return; }
      const waitMin = usedMin + cost > RL.minute && lastMin.length ? 60000 - (now - lastMin[0].t) + 50 : 0;
      const waitHour = usedHour + cost > RL.hour && RL.log.length ? 3600000 - (now - RL.log[0].t) + 50 : 0;
      const w = Math.max(200, waitMin, Math.min(waitHour, 60000));
      RL.waited += w;
      await sleep(w);
    }
  }
  async function call(cost, fn) {
    // 분당 한도는 금방 풀리지만 시간당 한도는 오래 걸려서, 시간당 한도에 걸리면 최대 1시간까지 기다리며 다시 시도합니다.
    for (let attempt = 0; attempt < 40; attempt++) {
      await spend(cost);
      try { return await fn(); } catch (e) {
        const msg = (e && e.message) || '';
        if (/rate limit/i.test(msg)) { const w = /per hour/i.test(msg) ? 120000 : 20000; RL.hits++; RL.hitMs += w; RL.lastErr = msg.slice(0, 60); await sleep(w); continue; }
        if (attempt >= 6) throw e;
        // 방금 만든 요소가 아직 보드에 반영되기 전이면 프레임에 넣기가 잠깐 실패할 수 있어요.
        if (/isn't inside a parent frame/i.test(msg) && attempt < 3) { await sleep(1500); continue; }
        throw e;
      }
    }
    throw new Error('미로 요청 한도에 계속 걸려요. 잠시 후 다시 시도해 주세요.');
  }
  // ---------- 보드 한 번에 읽기 ----------
  // 미로는 id 목록으로 읽으면 id 하나마다 50크레딧을 받아요(500개 = 25,000). 큰 보드를 프레임별로 읽으면 금방 1분 한도(100,000)에 걸려서
  // 보드를 열 때 준비가 1분 넘게 걸렸어요. 보드 전체를 한 번에 읽는 호출은 50크레딧이라, 많이 읽을 때는 전체를 읽어 골라 써요.
  const snap = { at: 0, map: null, p: null, gen: 0 };
  const dirty = () => { snap.at = 0; snap.gen++; };
  function snapshot() {
    if (snap.map && Date.now() - snap.at < 2500) return Promise.resolve(snap.map);
    // 읽기 시작한 뒤에 뭔가 바뀌었으면, 그 읽기가 끝난 다음 새로 읽어요. (바뀌기 전 모습을 돌려주지 않게)
    if (snap.p && snap.pGen !== snap.gen) return snap.p.then(() => snapshot(), () => snapshot());
    if (!snap.p) {
      const gen = snap.gen;
      snap.pGen = gen;
      snap.p = call(50, () => miro.board.get()).then((all) => {
        snap.map = new Map(all.map((i) => [i.id, i]));
        snap.at = gen === snap.gen ? Date.now() : 0; // 읽는 사이에 뭔가 바뀌었으면 다음엔 다시 읽어요
        snap.p = null;
        return snap.map;
      }).catch((e) => { snap.p = null; throw e; });
    }
    return snap.p;
  }
  async function bulkById(ids) {
    const m = await snapshot();
    const out = [], missing = [];
    for (const id of ids) { const it = m.get(id); if (it) out.push(it); else missing.push(id); }
    for (let k = 0; k < missing.length; k += 20) { // 방금 만든 요소 등 전체 목록에 아직 없는 것만 따로 읽어요
      const ch = missing.slice(k, k + 20);
      try { out.push(...(await call(50 * ch.length, () => miro.board.get({ id: ch })))); } catch (e) { /* 지워진 요소 */ }
    }
    return out;
  }
  const wr = (cost, fn) => call(cost, fn).then((v) => { dirty(); return v; }, (e) => { dirty(); throw e; });
  const api = {
    get: (q) => (q && Array.isArray(q.id) && q.id.length > 20) ? bulkById(q.id)
      : call(q && Array.isArray(q.id) ? 50 * Math.max(1, q.id.length) : 50, () => miro.board.get(q)),
    getById: (id) => call(50, () => miro.board.getById(id)),
    dataUrl: (img) => call(200, () => img.getDataUrl('preview')),
    createText: (o) => wr(50, () => miro.board.createText(o)),
    createShape: (o) => wr(50, () => miro.board.createShape(o)),
    createImage: (o) => wr(500, () => miro.board.createImage(o)),
    remove: (it) => wr(50, () => miro.board.remove(it)),
    original: (img) => call(500, () => img.getDataUrl('original')),
    groupItems: (g) => call(50, () => g.getItems()),
    frameAdd: (f, it) => wr(50, () => f.add(it)),
    sync: (it) => wr(50, () => it.sync()),
    group: (items) => wr(50, () => miro.board.group({ items })),
    ungroup: (g) => wr(50, () => g.ungroup()),
  };

  // ---------- 유틸 ----------
  async function pmap(arr, n, fn, onProgress) {
    const out = new Array(arr.length);
    let i = 0, done = 0;
    const worker = async () => {
      while (i < arr.length) {
        const k = i++;
        try { out[k] = await fn(arr[k], k); } catch (e) { out[k] = null; }
        done++;
        if (onProgress) onProgress(done, arr.length);
      }
    };
    await Promise.all(Array.from({ length: Math.min(n, arr.length) }, worker));
    return out;
  }

  async function getItems(ids) {
    if (!ids || !ids.length) return [];
    // 여러 묶음을 한꺼번에 요청해요. (하나씩 차례로 읽으면 큰 보드에서 오래 걸려요)
    return api.get({ id: ids });
  }

  // ---------- 이미지 지문 ----------
  const memFp = new Map();
  let fpMiss = 0; // 이 브라우저에 지문이 없어 새로 읽은 사진 수 (준비 시간 진단용)
  async function fingerprint(img) {
    const key = 'osh-fp:' + img.id;
    if (memFp.has(key)) return memFp.get(key);
    let v = null;
    try { v = localStorage.getItem(key); } catch (e) { /* 저장소 사용 불가 */ }
    if (!v) {
      fpMiss++;
      const d = await api.dataUrl(img);
      const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(d));
      v = Array.from(new Uint8Array(buf)).map((b) => b.toString(16).padStart(2, '0')).join('');
      try { localStorage.setItem(key, v); } catch (e) { /* 용량 초과 등 */ }
    }
    memFp.set(key, v);
    return v;
  }

  // ---------- 위치 계산 ----------
  // 프레임 안의 요소는 좌표가 프레임 왼쪽 위 기준이라 보드 기준으로 바꿉니다.
  // 표 칸 안에 들어간 요소는 공식 SDK가 좌표를 주지 않아 null을 돌려줍니다.
  function makeGeo() {
    const cache = new Map();
    async function parent(id) {
      if (!cache.has(id)) cache.set(id, await api.getById(id).catch(() => null));
      return cache.get(id);
    }
    async function rect(item) {
      if (item.x == null || item.y == null) return null;
      let x = item.x, y = item.y;
      if (item.parentId && item.relativeTo === 'parent_top_left') {
        const p = await parent(item.parentId);
        if (!p || p.x == null) return null;
        x += p.x - p.width / 2;
        y += p.y - p.height / 2;
      }
      const w = item.width || 0, h = item.height || 0;
      return { x, y, w, h, l: x - w / 2, t: y - h / 2, r: x + w / 2, b: y + h / 2 };
    }
    return { rect, parent };
  }

  // ---------- 원본 제품명(캡션) ----------
  // 출처 사진의 캡션 텍스트를 찾아 이름·글씨 모양·사진 대비 위치/크기 비율을 기억합니다.
  // 사진과 캡션이 그룹이면 그룹에서, 아니면 같은 프레임에서 사진 바로 아래 텍스트를 찾습니다.
  const capCache = new Map();
  function isCaptionText(s) {
    return s && !isTagText(s) && !s.startsWith('&#') && !s.includes(STAR_CHAR);
  }
  // 출처 보드를 읽을 때 한 번에 모든 사진의 제품명을 찾아 둡니다. (검수 목록에 이름을 붙일 때 다시 조회하지 않게)
  function capOf(img, t) {
    const st = t.style || {};
    return {
      name: strip(t.content), content: t.content,
      style: { color: st.color, fontFamily: st.fontFamily, textAlign: st.textAlign || 'center' },
      relFs: (st.fontSize || 14) / img.width, relW: (t.width || img.width) / img.width, relDy: (t.y - img.y) / img.height,
    };
  }
  function prefetchCaptions(kids) {
    const texts = kids.filter((t) => t.type === 'text' && t.x != null && isCaptionText(strip(t.content)));
    const byGroup = new Map();
    texts.forEach((t) => { if (t.groupId) { if (!byGroup.has(t.groupId)) byGroup.set(t.groupId, []); byGroup.get(t.groupId).push(t); } });
    for (const img of kids) {
      if (img.type !== 'image' || img.x == null || !img.width) continue;
      const bottom = img.y + img.height / 2;
      let cands = img.groupId ? (byGroup.get(img.groupId) || []) : [];
      // 같은 그룹 안의 사진 위 태그(예: 브라운(블랙아님))는 제품명이 아니에요. 사진 아래 글씨를 먼저 써요.
      const below = cands.filter((t) => t.y > bottom - 20);
      if (below.length) cands = below;
      if (!cands.length) {
        cands = texts.filter((t) => Math.abs(t.x - img.x) < img.width * 0.6 && t.y > bottom - 20 && t.y < bottom + img.height * 0.5);
      }
      cands = [...cands].sort((a, b) => a.y - b.y);
      const cap = cands[0] ? capOf(img, cands[0]) : { name: '' };
      capCache.set(img.id, cap);
      try { localStorage.setItem('osh-cap:' + img.id, JSON.stringify(cap)); } catch (e) { /* 무시 */ }
    }
  }
  async function sourceCaption(sourceId) {
    if (capCache.has(sourceId)) return capCache.get(sourceId);
    let cached = null;
    try { cached = JSON.parse(localStorage.getItem('osh-cap:' + sourceId) || 'null'); } catch (e) { /* 무시 */ }
    if (cached) { capCache.set(sourceId, cached); return cached; }
    let cap = null;
    try {
      const img = await api.getById(sourceId);
      let candidates = [];
      if (img.groupId) {
        const g = await api.getById(img.groupId);
        candidates = (await api.groupItems(g)).filter((i) => i.type === 'text' && isCaptionText(strip(i.content)));
        const bottom = img.y + img.height / 2;
        const below = candidates.filter((t) => t.y > bottom - 20);
        if (below.length) candidates = below;
        candidates.sort((a, b) => a.y - b.y);
      } else if (img.parentId) {
        const f = await api.getById(img.parentId);
        const kids = await getItems(f.childrenIds);
        const top = img.y - img.height / 2, bottom = img.y + img.height / 2;
        candidates = kids.filter((t) => t.type === 'text' && isCaptionText(strip(t.content)) &&
          Math.abs(t.x - img.x) < img.width * 0.6 && t.y > bottom - 20 && t.y < bottom + img.height * 0.5);
        candidates.sort((a, b) => a.y - b.y);
      }
      const t = candidates[0];
      if (t && img.width) {
        const st = t.style || {};
        cap = {
          name: strip(t.content),
          content: t.content,
          style: { color: st.color, fontFamily: st.fontFamily, textAlign: st.textAlign || 'center' },
          relFs: (st.fontSize || 14) / img.width,
          relW: (t.width || img.width) / img.width,
          relDy: (t.y - img.y) / img.height,
        };
      }
    } catch (e) { /* 캡션 없음 */ }
    cap = cap || { name: '' };
    capCache.set(sourceId, cap);
    try { localStorage.setItem('osh-cap:' + sourceId, JSON.stringify(cap)); } catch (e) { /* 무시 */ }
    return cap;
  }

  // ---------- 프레임 시즌 자동 인식 ----------
  // 프레임 제목이나 안의 큰 글씨("26WI", "캐리재촬영 (26WT)" 등)에서 시즌 코드를 찾습니다.
  async function detectSeason(frame) {
    const fromTitle = parseSeason(frame.title);
    if (fromTitle) return fromTitle.code;
    const kids = await getItems((frame.childrenIds || []).slice(0, 500));
    const texts = kids.filter((k) => k.type === 'text')
      .map((k) => ({ s: strip(k.content), fs: (k.style && k.style.fontSize) || 0 }))
      .filter((t) => parseSeason(t.s))
      .sort((a, b) => b.fs - a.fs);
    return texts.length ? parseSeason(texts[0].s).code : null;
  }

  // ---------- 출처 인덱스 ----------
  // 지문 -> { fp, sources: [{ kind, order, sourceId }] }
  // 같은 사진이 여러 보드에 있을 수 있어서 출처를 모두 기억하고, 판단은 착장안 시즌에 맞춰 합니다.
  async function buildIndex(cfg, onProgress) {
    const t0 = Date.now(), miss0 = fpMiss;
    const jobs = [];
    const copyJobs = [];
    // 착장안 시즌의 NEW 시즌 보드(의류·ACC)도, 착장에 쓴 제품을 그 자리에서 회색으로 덮어요.
    const curSeasons = new Set(outfitSeasons(cfg));
    // 시즌 보드들을 한꺼번에 읽어요. (보드를 하나씩 차례로 읽으면 준비에 1분 넘게 걸렸어요)
    const wanted = Object.entries(cfg.frames).filter(([, fc]) => fc.kind !== 'outfit' && (fc.kind === 'copy' || !(KINDS[fc.kind].needsSeason && !fc.season)));
    const loaded = await Promise.all(wanted.map(async ([fid, fc]) => {
      const f = await api.getById(fid).catch(() => null);
      if (!f || f.type !== 'frame') return null;
      return { fc, f, kids: await getItems(f.childrenIds) };
    }));
    for (const L of loaded) {
      if (!L) continue;
      const { fc, f, kids } = L;
      if (fc.kind === 'copy') {
        // 실물 복제 탭: 출처로 쓰지 않고, 착장에 쓴 제품을 회색 처리할 때만 써요.
        kids.filter((k) => k.type === 'image').forEach((img) => copyJobs.push({ img, frame: f }));
        continue;
      }
      const order = fc.season ? seasonOrder(fc.season) : null;
      kids.filter((k) => k.type === 'image').forEach((img) => jobs.push({ img, kind: fc.kind, order }));
      if ((fc.kind === 'clothes' || fc.kind === 'acc') && curSeasons.has(fc.season)) kids.filter((k) => k.type === 'image').forEach((img) => copyJobs.push({ img, frame: f, source: true }));
      prefetchCaptions(kids);
    }
    const tRead = Date.now();
    const fps = await pmap(jobs, 8, (j) => fingerprint(j.img), onProgress && ((d, t) => onProgress('출처 사진 읽는 중', d, t)));
    const index = new Map();
    jobs.forEach((j, k) => {
      const fp = fps[k];
      if (!fp) return;
      if (!index.has(fp)) index.set(fp, { fp, sources: [] });
      index.get(fp).sources.push({ kind: j.kind, order: j.order, sourceId: j.img.id });
    });
    // 실물 복제 탭 사진: 지문 -> [{ img, frame }]
    const cfps = await pmap(copyJobs, 8, (j) => fingerprint(j.img));
    index.copies = new Map();
    copyJobs.forEach((j, k) => {
      const fp = cfps[k];
      if (!fp) return;
      if (!index.copies.has(fp)) index.copies.set(fp, []);
      index.copies.get(fp).push(j);
    });
    index.stats = { ms: Date.now() - t0, readMs: tRead - t0, images: jobs.length, miss: fpMiss - miss0, rl: { waited: RL.waited, hits: RL.hits, hitMs: RL.hitMs, err: RL.lastErr } };
    // 제품명으로 찾기: 정규화한 이름 -> 지문 (제품명만 쓰면 사진 끌어오기, 아더컬러 찾기에 써요)
    index.byName = new Map();
    for (const ie of index.values()) {
      for (const src of ie.sources) {
        const cap = capCache.get(src.sourceId);
        if (cap && cap.name) { const n = normName(cap.name); if (!index.byName.has(n)) index.byName.set(n, { fp: ie.fp, name: cap.name, sourceId: src.sourceId }); }
      }
    }
    return index;
  }

  // 착장안 시즌(seasonOrd) 기준으로 한 출처를 판단합니다.
  function roleOfSource(src, seasonOrd) {
    switch (src.kind) {
      case 'clothes': return src.order === seasonOrd ? 'new' : src.order < seasonOrd ? 'prev' : 'future';
      case 'acc':     return src.order === seasonOrd ? 'new' : src.order < seasonOrd ? 'exclude' : 'future';
      case 'carry':   return 'carry';
      case 'prev':    return 'prev';
      case 'exclude': return 'exclude';
      default:        return null;
    }
  }
  // 여러 출처 중 우선순위가 가장 높은 판단을 고릅니다. (뉴 > 캐리재촬영 > 이전시즌 > 태그 제외 > 다음 시즌)
  function classify(indexEntry, seasonOrd) {
    let best = null;
    for (const src of indexEntry.sources) {
      const role = roleOfSource(src, seasonOrd);
      if (!role) continue;
      if (!best || ROLES[role].priority > ROLES[best.role].priority) best = { role, sourceId: src.sourceId, fp: indexEntry.fp };
    }
    return best;
  }

  async function nameOf(sourceId) { return (await sourceCaption(sourceId)).name || ''; }

  // ---------- 제품명 ----------
  // 띄어쓰기·대소문자를 무시하고 비교해요. 예) "브리즈 울롤넥탑_Red" = "브리즈울롤넥탑_red"
  // 맥에서 붙여 넣은 제품명은 한글 자모가 풀린 형태(NFD)로 저장돼 있기도 해서, 합친 형태(NFC)로 맞춰서 비교해요.
  const normName = (s) => strip(s).normalize('NFC').replace(/\s+/g, '').toLowerCase();
  // 컬러를 뺀 제품 이름: 마지막 '_' 앞부분. 예) "브리즈울롤넥탑_red" → "브리즈울롤넥탑"
  const baseName = (s) => { const n = normName(s); const i = n.lastIndexOf('_'); return i > 0 ? n.slice(0, i) : n; };
  const colorOf = (s) => { const n = strip(s); const i = n.lastIndexOf('_'); return i > 0 ? n.slice(i + 1) : ''; };

  // ---------- 착장안 스캔 ----------
  // season을 주면 그 시즌 착장안 프레임만 봅니다.
  async function scanOutfits(cfg, season, onProgress) {
    const geo = makeGeo();
    const frames = [];
    for (const [fid, fc] of Object.entries(cfg.frames)) {
      if (fc.kind !== 'outfit' || (season && fc.season !== season)) continue;
      const f = await api.getById(fid).catch(() => null);
      if (f && f.type === 'frame') frames.push(f);
    }
    frames.sort((a, b) => (a.x - a.width / 2) - (b.x - b.width / 2) || (a.y - b.y));

    const images = [], marks = [], tags = [], texts = [];
    let tableInOutfit = false;
    for (let fi = 0; fi < frames.length; fi++) {
      const f = frames[fi];
      const left = f.x - f.width / 2;
      const kids = await getItems(f.childrenIds);
      for (const k of kids) {
        if (k.type === 'table') { tableInOutfit = true; continue; }
        if (k.type !== 'image' && k.type !== 'emoji' && k.type !== 'text') continue;
        const r = await geo.rect(k);
        if (!r) continue;
        if (k.type === 'image') {
          images.push({ item: k, r, frameIndex: fi, col: Math.floor((r.x - left) / cfg.colWidth) });
        } else if (k.type === 'emoji') {
          marks.push({ item: k, r });
        } else {
          const s = strip(k.content);
          if (s.includes(STAR_CHAR)) marks.push({ item: k, r });
          else if (isTagText(s)) tags.push({ item: k, r, kind: tagKind(s) });
          else if (s) texts.push({ item: k, r });
        }
      }
    }
    // 프레임에 못 붙고 보드 위에 떠 있는 ⭐·이전시즌 태그(프레임이 잠겨 있을 때 생겨요)도 세고, 프레임에 다시 붙여 봐요.
    try {
      const loose = (await api.get({ type: 'text' })).filter((t) => !t.parentId && t.x != null &&
        (strip(t.content).includes(STAR_CHAR) || isTagText(strip(t.content))));
      for (const t of loose) {
        const f = frames.find((q) => Math.abs(t.x - q.x) <= q.width / 2 && Math.abs(t.y - q.y) <= q.height / 2);
        if (!f) continue;
        const w = t.width || 0, h = t.height || 0;
        const r = { x: t.x, y: t.y, w, h, l: t.x - w / 2, t: t.y - h / 2, r: t.x + w / 2, b: t.y + h / 2 };
        if (strip(t.content).includes(STAR_CHAR)) marks.push({ item: t, r }); else tags.push({ item: t, r, kind: tagKind(strip(t.content)) });
        api.frameAdd(f, t).catch(() => {});
      }
    } catch (e) { /* 못 읽으면 건너뜀 */ }
    const fps = await pmap(images, 8, (o) => fingerprint(o.item), onProgress && ((d, t) => onProgress('착장안 사진 읽는 중', d, t)));
    images.forEach((o, k) => { o.fp = fps[k]; });
    images.sort(outfitOrder);
    return { frames, images, marks, tags, texts, tableInOutfit };
  }

  function outfitOrder(a, b) {
    return a.frameIndex - b.frameIndex || a.col - b.col || a.r.t - b.r.t || a.r.l - b.r.l;
  }

  // 별표: 사진 왼쪽 위 모서리 근처에 이모지나 ⭐ 텍스트가 있으면 달린 것으로 봅니다.
  function hasStar(o, scan) {
    const r = o.r;
    return scan.marks.some((m) =>
      m.r.x >= r.l - r.w * 0.35 && m.r.x <= r.l + r.w * 0.5 &&
      m.r.y >= r.t - r.h * 0.35 && m.r.y <= r.t + r.h * 0.4);
  }
  function starsOf(o, scan) {
    const r = o.r;
    return scan.marks.filter((m) =>
      m.r.x >= r.l - r.w * 0.35 && m.r.x <= r.l + r.w * 0.5 &&
      m.r.y >= r.t - r.h * 0.35 && m.r.y <= r.t + r.h * 0.4);
  }
  // 이전시즌 태그: 사진 영역(조금 넓혀서) 안에 "이전시즌" 텍스트가 있으면 달린 것으로 봅니다.
  function hasTag(o, scan, plain) {
    const r = o.r;
    return scan.tags.some((t) => (!plain || (t.kind || PREV_TAG_PLAIN) === plain) &&
      t.r.x >= r.l - 80 && t.r.x <= r.r + 80 && t.r.y >= r.t - 200 && t.r.y <= r.b + 80);
  }
  // 제품명: 사진 아래쪽(사진 아래 절반 ~ 사진 높이의 60% 아래)에 텍스트가 있으면 달린 것으로 봅니다.
  function hasCaption(o, scan) {
    const r = o.r;
    return scan.texts.some((t) =>
      t.r.x >= r.l - r.w * 0.2 && t.r.x <= r.r + r.w * 0.2 && t.r.y >= r.t + r.h * 0.5 && t.r.y <= r.b + r.h * 0.6);
  }

  // ---------- 검수 (시즌 하나 기준) ----------
  async function audit(cfg, index, season, onProgress) {
    const seasonOrd = seasonOrder(season);
    const scan = await scanOutfits(cfg, season, onProgress);
    const byFp = new Map();
    const missingStar = [], duplicateStars = [], missingTag = [], unknown = [], missingCaption = [], future = [];
    for (const o of scan.images) {
      const ie = o.fp ? index.get(o.fp) : null;
      const e = ie ? classify(ie, seasonOrd) : null;
      o.entry = e;
      if (!e) { unknown.push(o); continue; }
      if (!hasCaption(o, scan)) missingCaption.push(o);
      const wantTag = tagOfRole(e.role); // 이전시즌 → '이전시즌', 캐리재촬영 → '캐리재촬영' (쓴 곳마다)
      if (wantTag && !hasTag(o, scan, wantTag)) missingTag.push(o);
      if (ROLES[e.role].star) {
        if (!byFp.has(o.fp)) byFp.set(o.fp, []);
        byFp.get(o.fp).push(o);
      } else if (e.role === 'future') {
        future.push(o);
      }
    }
    for (const [fp, list] of byFp) {
      list.sort(outfitOrder);
      const first = list[0];
      if (!hasStar(first, scan)) missingStar.push(first);
      const extra = list.slice(1).filter((o) => hasStar(o, scan));
      if (extra.length) duplicateStars.push({ entry: first.entry, first, extra });
    }
    // 아직 착장에 안 쓰인 이번 시즌 뉴 제품 (캐리재촬영은 시즌과 무관해서 목록에서 뺍니다)
    const unused = [];
    for (const ie of index.values()) {
      const e = classify(ie, seasonOrd);
      if (e && e.role === 'new' && !byFp.has(ie.fp)) unused.push(e);
    }
    // 시즌이 바뀌어 더는 ⭐ 대상이 아닌 제품(이전시즌·태그 제외)에 남아 있는 ⭐
    const wrongStars = [];
    for (const o of scan.images) {
      if (!o.entry || ROLES[o.entry.role].star) continue;
      const ms = starsOf(o, scan);
      if (ms.length) wrongStars.push({ o, marks: ms });
    }
    // 시즌이 바뀌어 더는 이전시즌이 아닌 제품에 남아 있는 이전시즌 태그
    const wrongTags = [];
    for (const o of scan.images) {
      if (!o.entry) continue;
      const want = tagOfRole(o.entry.role);
      const r = o.r;
      const ts = scan.tags.filter((t) => (t.kind || PREV_TAG_PLAIN) !== want && t.r.x >= r.l - 80 && t.r.x <= r.r + 80 && t.r.y >= r.t - 200 && t.r.y <= r.b + 80);
      if (ts.length) wrongTags.push({ o, tags: ts });
    }
    return { season, scan, missingStar, duplicateStars, missingTag, unknown, unused, missingCaption, future, wrongStars, wrongTags };
  }

  // ---------- 아더컬러 · 같이 쓴 제품 ----------
  // 착장안에 넣은 제품(o)에 대해:
  //  - others: 같은 제품의 다른 컬러 (아직 착장에 안 쓴 것 먼저)
  //  - together: 같은 제품(다른 컬러 포함)과 같은 착장(열)에 쓰인 다른 제품 = 스타일링된 하의·신발 등
  // ---------- 촬영 순서 제안 ----------
  // 착장을 하의(없으면 상·하의) 기준으로 묶어 촬영 순서를 제안해요. 보드는 건드리지 않아요.
  // 같은 하의끼리 모으고, 같은 제품의 다른 컬러 하의는 이어서 놓아요. 바로 이어지는 두 착장이 같은 상의·신발을 쓰면 알려 줘요.
  const ROW_LABELS = ['착장번호', '아우터', '상의', '상·하의', '하의', '가방', 'acc', '신발'];
  async function shootOrder(cfg, index, season) {
    const res = await audit(cfg, index, season);
    const colW = cfg.colWidth || DEFAULTS.colWidth;
    const offs = [];
    let acc = 0;
    for (const f of res.scan.frames) { offs.push(acc); acc += Math.max(1, Math.round(f.width / colW)); }
    const outfits = new Map();
    for (const o of res.scan.images) {
      if (!o.entry) continue;
      const f = res.scan.frames[o.frameIndex];
      const grid = await gridOf(f, colW);
      const y = o.r.y - (f.y - f.height / 2);
      const row = grid.rows.findIndex((r) => y >= r[0] && y < r[1]);
      const no = (offs[o.frameIndex] || 0) + o.col + 1;
      if (!outfits.has(no)) outfits.set(no, { no, items: [] });
      outfits.get(no).items.push({ row, label: ROW_LABELS[row] || '기타', name: (await nameOf(o.entry.sourceId)) || '이름 없는 제품', itemId: o.item.id });
    }
    const list = [...outfits.values()].sort((a, b) => a.no - b.no);
    for (const of of list) {
      const bottom = of.items.find((i) => i.row === 4) || of.items.find((i) => i.row === 3);
      of.bottom = bottom ? bottom.name : '';
      of.anchorId = (bottom || of.items[0]).itemId;
      of.tops = of.items.filter((i) => i.row === 2).map((i) => i.name);
      of.shoes = of.items.filter((i) => i.row === 7).map((i) => i.name);
    }
    // 하의별 묶음: 처음 나온 순서대로, 같은 제품(다른 컬러)은 이어서
    const groups = [];
    for (const of of list) {
      let g = groups.find((q) => q.bottom === of.bottom);
      if (!g) { g = { bottom: of.bottom, base: of.bottom ? baseName(of.bottom) : '', outfits: [] }; groups.push(g); }
      g.outfits.push(of);
    }
    const ordered = [];
    for (const g of groups) {
      if (ordered.includes(g)) continue;
      ordered.push(g);
      if (g.base) for (const q of groups) if (q !== g && q.base === g.base && !ordered.includes(q)) ordered.push(q);
    }
    const noBottom = ordered.filter((g) => !g.bottom);
    const withBottom = ordered.filter((g) => g.bottom);
    const final = [...withBottom, ...noBottom];
    const order = final.flatMap((g) => g.outfits);
    const warnings = [];
    for (let k = 1; k < order.length; k++) {
      const a = order[k - 1], b = order[k];
      const top = a.tops.find((t) => b.tops.includes(t));
      const shoe = a.shoes.find((t) => b.shoes.includes(t));
      if (top) warnings.push('착장 ' + a.no + ' → ' + b.no + ': 같은 상의(' + top + ')가 이어져요');
      if (shoe) warnings.push('착장 ' + a.no + ' → ' + b.no + ': 같은 신발(' + shoe + ')이 이어져요');
    }
    return { season, groups: final.map((g) => ({ bottom: g.bottom || '하의 없음', outfits: g.outfits.map((o) => ({ no: o.no, anchorId: o.anchorId })) })),
      order: order.map((o) => o.no), warnings, count: list.length };
  }

  // 선택한 제품 하나에 대해: 그 제품을 쓴 모든 착장(같이 코디한 제품 포함)과, 다른 컬러의 사용 여부를 돌려줘요.
  async function suggestFor(o, index, res, cfg) {
    if (!o.entry || !index.byName) return null;
    const name = await nameOf(o.entry.sourceId);
    if (!name) return null;
    const base = baseName(name);
    const colW = (cfg && cfg.colWidth) || DEFAULTS.colWidth;
    const offs = [];
    let acc = 0;
    for (const f of res.scan.frames) { offs.push(acc); acc += Math.max(1, Math.round(f.width / colW)); }
    const outfitNo = (x) => (offs[x.frameIndex] || 0) + x.col + 1;
    const keyOf = (x) => x.frameIndex + ':' + x.col;
    // 다른 컬러: 썼는지, 썼다면 어느 착장인지
    const others = [];
    for (const [n, v] of index.byName) {
      if (baseName(n) !== base || v.fp === o.fp) continue;
      if (others.some((q) => q.fp === v.fp)) continue;
      const uses = res.scan.images.filter((x) => x.fp === v.fp);
      others.push({ name: v.name, color: colorOf(v.name), fp: v.fp, sourceId: v.sourceId, used: uses.length > 0,
        usedIn: uses.map((x) => ({ no: outfitNo(x), itemId: x.item.id })) });
    }
    others.sort((a, b) => (a.used - b.used) || a.name.localeCompare(b.name));
    // 이 제품(같은 컬러)을 쓴 착장 전부와, 착장마다 같이 코디한 제품
    const outfits = [];
    const seenCols = new Set();
    for (const u of res.scan.images.filter((x) => x.fp === o.fp)) {
      if (seenCols.has(keyOf(u))) continue;
      seenCols.add(keyOf(u));
      const items = [];
      const seen = new Set();
      for (const x of res.scan.images) {
        if (keyOf(x) !== keyOf(u) || x.fp === o.fp || !x.entry || seen.has(x.fp)) continue;
        seen.add(x.fp);
        items.push({ name: (await nameOf(x.entry.sourceId)) || '이름 없는 제품', itemId: x.item.id });
      }
      outfits.push({ no: outfitNo(u), itemId: u.item.id, current: keyOf(u) === keyOf(o), items });
    }
    outfits.sort((a, b) => a.no - b.no);
    const together = outfits.reduce((n, q) => n + q.items.length, 0);
    return { at: Date.now(), name, itemId: o.item.id, others, outfits, together: new Array(together).fill(0) };
  }

  // ---------- 실물 복제 탭 회색 처리 ----------
  const COPY_MARK = '착장 사용';
  const isCopyMark = (it) => it.type === 'shape' && strip(it.content) === COPY_MARK;
  // used: 착장에 쓰인 지문 집합. full=true면 착장에서 빠진 제품의 회색 덮개는 걷어내요.
  // 대상: '실물 복제' 보드의 사진 + 착장안 시즌의 NEW 시즌 보드 사진(source). 시즌 보드에서는 덮개를 제품 묶음에 넣어 같이 움직이게 해요.
  async function syncCopies(index, usedFps, full) {
    if (!index.copies || !index.copies.size) return { added: 0, removed: 0, source: 0 };
    const geo = makeGeo();
    let added = 0, removed = 0, source = 0;
    const marksByFrame = new Map();
    const kept = new Set();
    const nowById = new Map(); // 프레임을 한 번만 읽어 사진의 지금 위치를 알아요
    const marksOf = async (f) => {
      if (!marksByFrame.has(f.id)) {
        const fresh = await api.getById(f.id);
        const kids = await getItems(fresh.childrenIds);
        kids.forEach((k) => nowById.set(k.id, k));
        marksByFrame.set(f.id, kids.filter(isCopyMark));
      }
      return marksByFrame.get(f.id);
    };
    for (const [fp, list] of index.copies) {
      const used = usedFps.has(fp);
      if (!used && !full) continue;
      for (const job of list) {
        const frame = job.frame;
        let img = job.img;
        const marks = await marksOf(frame);
        img = nowById.get(img.id); // 정렬·정리로 옮겨졌을 수 있어 지금 위치로. 프레임에서 빠진 사진은 건너뛰어요
        if (!img) continue;
        const near = marks.filter((m) => Math.abs(m.x - img.x) < img.width * 0.3 && Math.abs(m.y - img.y) < img.height * 0.3);
        if (used && !near.length) {
          const r = await geo.rect(img);
          if (!r) continue;
          const sh = await api.createShape({
            shape: 'rectangle', content: '<p><strong>' + COPY_MARK + '</strong></p>',
            x: r.x, y: r.y, width: r.w, height: r.h,
            style: { fillColor: '#8a8a8a', fillOpacity: job.source ? 0.5 : 0.6, borderOpacity: 0, color: '#ffffff', fontSize: Math.max(24, Math.round(r.w * 0.1)), textAlign: 'center', textAlignVertical: 'middle' },
          });
          await attachToFrame(sh, img);
          if (job.source) await joinGroup(img, sh);
          marks.push(sh); kept.add(sh.id);
          added++; if (job.source) source++;
        } else if (used) {
          near.forEach((m) => kept.add(m.id));
          // 사진과 어긋났으면(크기 정리 등) 다시 맞춰요.
          const m = near[0];
          if (Math.abs(m.x - img.x) > 4 || Math.abs(m.y - img.y) > 4 || Math.abs(m.width - img.width) > 4 || Math.abs(m.height - img.height) > 4) {
            try { await removeMark(m); kept.delete(m.id); marksByFrame.set(frame.id, marks.filter((x) => x.id !== m.id)); } catch (e) { /* 다음에 */ }
            const r = await geo.rect(img);
            if (r) {
              const sh = await api.createShape({ shape: 'rectangle', content: '<p><strong>' + COPY_MARK + '</strong></p>', x: r.x, y: r.y, width: r.w, height: r.h,
                style: { fillColor: '#8a8a8a', fillOpacity: job.source ? 0.5 : 0.6, borderOpacity: 0, color: '#ffffff', fontSize: Math.max(24, Math.round(r.w * 0.1)), textAlign: 'center', textAlignVertical: 'middle' } });
              await attachToFrame(sh, img);
              if (job.source) await joinGroup(img, sh);
              marksByFrame.get(frame.id).push(sh); kept.add(sh.id);
            }
          }
        } else if (!used && near.length) {
          for (const m of near) { await removeMark(m); removed++; }
          marksByFrame.set(frame.id, marks.filter((m) => !near.includes(m)));
        }
      }
    }
    // 전체를 맞출 때: 사진과 떨어져 혼자 남은 덮개(제품을 옮기거나 지운 자리)는 걷어요.
    if (full) {
      for (const [, marks] of marksByFrame) for (const m of marks) {
        if (kept.has(m.id)) continue;
        try { await removeMark(m); removed++; } catch (e) { /* 이미 없음 */ }
      }
    }
    return { added, removed, source };
  }
  // 덮개를 지워요. 제품 묶음에 들어 있으면 묶음에서 빼고 나머지는 다시 묶어요.
  async function removeMark(m) {
    const t = await api.getById(m.id);
    let rest = null;
    if (t.groupId) {
      const g = await api.getById(t.groupId);
      rest = (await api.groupItems(g)).filter((x) => x.id !== t.id);
      await api.ungroup(g);
    }
    await api.remove(await api.getById(m.id));
    if (rest && rest.length > 1) await api.group(await getItems(rest.map((x) => x.id)));
  }

  // ---------- 제품명만 쓰면 사진 끌어오기 ----------
  // 착장안에 쓴 글씨가 시즌 보드 제품명과 정확히 같으면, 그 제품 사진(원본 화질)을 글씨 바로 위에 넣고 묶어요.
  // 사진 지문이 원본과 같아서, 넣은 뒤에는 ⭐·이전시즌 태그·크기 맞춤이 평소처럼 돼요.
  // 쓴 글씨로 제품 찾기. 컬러까지 쓰면(이름_컬러) 그 제품, 이름만 쓰면 컬러가 하나뿐일 때 그 제품.
  //  → { hit } | { colors: [...] } (컬러가 여러 개라 못 고름) | null (없음)
  function findByName(index, text) {
    if (!index || !index.byName) return null;
    const key = normName(text);
    if (!key) return null;
    const hit = index.byName.get(key);
    if (hit) return { hit };
    if (key.includes('_')) return null;
    const cands = [...index.byName].filter(([n]) => baseName(n) === key).map(([, v]) => v);
    if (cands.length === 1) return { hit: cands[0] };
    if (cands.length > 1) return { colors: cands.map((v) => colorOf(v.name)).filter(Boolean) };
    return null;
  }
  async function placeFromName(textItem, index, floatFrame) {
    const found = findByName(index, textItem.content);
    if (!found) return null;
    if (!found.hit) return found;
    const hit = found.hit;
    const src = await api.getById(hit.sourceId);
    const data = await api.original(src);
    const geo = makeGeo();
    const r = await geo.rect(textItem);
    if (!r) return null;
    const w = src.width, h = src.height;
    const img = await api.createImage({ url: data, x: r.x, y: r.t - 30 - h / 2, width: w });
    await attachToFrame(img, textItem);
    // 글씨가 흰 보드에 못 붙고 떠 있던 경우: 사진과 글씨를 그 흰 보드에 붙여 봐요.
    if (floatFrame && !textItem.parentId) {
      for (const it of [img, textItem]) { try { await api.frameAdd(await api.getById(floatFrame.id), it); } catch (e) { /* 잠겨 있으면 다음 확인 때 */ } }
      try { textItem = await api.getById(textItem.id); } catch (e) { /* 그대로 */ }
    }
    // 쓴 글씨를 다른 제품명과 같은 모양으로: 시즌 보드의 정확한 이름, Noto Sans 36 굵게, 가운데
    try {
      textItem.content = '<p><strong>' + strip(hit.name).normalize('NFC').replace(/[<>&]/g, '') + '</strong></p>';
      textItem.style = Object.assign({}, textItem.style, { fontFamily: 'noto_sans', fontSize: 36, textAlign: 'center' });
      await api.sync(textItem);
    } catch (e) { /* 모양을 못 바꿔도 사진은 그대로 */ }
    try { await api.group(await getItems([img.id, textItem.id])); } catch (e) { /* 묶지 못하면 그대로 */ }
    return { img, name: hit.name };
  }

  // ---------- 라인시트 순서로 시즌 보드 정렬 ----------
  // ---------- 구글 시트 연결 ----------
  // 라인시트(구글 시트)에 붙인 연결 주소(Apps Script 웹앱)로 라인시트를 읽고, 컨텐츠 파트 탭을 회색 처리해요.
  // 연결 주소는 이 미로 보드 안에만 저장해요. (회사 자료라 공개 저장소에는 아무것도 올리지 않아요)
  const sheetCache = new Map(); // 시즌 → { at, url, items }
  // 라인시트는 시즌마다 다른 구글 시트예요. 어느 시즌 것을 볼지 같이 보내요. (안 정하면 이 보드의 최신 착장안 시즌)
  const sheetSeason = (cfg, season) => season || outfitSeasons(cfg)[0] || '';
  async function sheetCall(cfg, body) {
    if (!cfg.sheetApi) return null;
    const u = new URL(cfg.sheetApi);
    const key = u.searchParams.get('key') || '';
    u.search = '';
    // 본문을 text/plain으로 보내야 브라우저가 사전 확인 요청 없이 Apps Script로 보낼 수 있어요.
    const r = await fetch(u.toString(), { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' }, body: JSON.stringify(Object.assign({ key }, body)) });
    const j = await r.json();
    if (j && j.error) throw new Error('구글 시트 연결: ' + j.error);
    return j;
  }
  async function sheetLineSheet(cfg, force, season) {
    if (!cfg.sheetApi) return null;
    const s = sheetSeason(cfg, season);
    const hit = sheetCache.get(s);
    if (!force && hit && hit.url === cfg.sheetApi && Date.now() - hit.at < 5 * 60000) return hit.items;
    const j = await sheetCall(cfg, { action: 'linesheet', season: s });
    const items = [];
    for (const it of (j && j.items) || []) {
      for (const color of String(it.color || '').split(/[\/,]/).map((x) => x.trim()).filter(Boolean)) items.push({ no: it.no || '', name: it.name, color });
      if (!String(it.color || '').trim()) items.push({ no: it.no || '', name: it.name, color: '' });
    }
    items.nosheet = !!(j && j.nosheet);
    sheetCache.set(s, { at: Date.now(), url: cfg.sheetApi, items });
    return items;
  }
  // 착장안에 쓴 제품을 구글 시트 '컨텐츠 파트' 탭에서 회색 처리해요. full이면 착장에서 뺀 제품의 회색도 걷어요.
  async function sheetMarkUsed(cfg, index, images, full, season) {
    if (!cfg.sheetApi || !index || !index.byName) return null;
    const byFp = new Map();
    for (const [n, v] of index.byName) if (!byFp.has(v.fp)) byFp.set(v.fp, n);
    const used = [...new Set(images.map((o) => byFp.get(o.fp)).filter(Boolean))];
    if (!used.length && !full) return { grayed: 0, restored: 0 };
    return sheetCall(cfg, { action: 'mark', used, full: !!full, season: sheetSeason(cfg, season) });
  }

  // 라인시트(첫 번째 탭)에서 바뀐 제품명·컬러명을 컨텐츠 파트 탭에 반영하게 하고, 바뀐 이름 목록을 받아요.
  async function sheetSync(cfg, season) {
    if (!cfg.sheetApi) return null;
    return sheetCall(cfg, { action: 'sync', since: cfg.lastRenameAt || 0, season: sheetSeason(cfg, season) });
  }
  // 지금까지 라인시트에서 바뀐 이름 기록 전부 (보드를 한 번에 맞출 때)
  async function sheetRenamesAll(cfg, season) {
    if (!cfg.sheetApi) return null;
    return sheetCall(cfg, { action: 'sync', since: 0, season: sheetSeason(cfg, season) });
  }
  // 라인시트에서 이름이 바뀐 제품의 미로 제품명(시즌 보드·착장안 전부)을 새 이름으로 바꿔요.
  // valid(지금 라인시트에 있는 이름 목록)를 주면: 이미 라인시트와 같은 이름은 건드리지 않고, 바뀐 기록을 순서대로 따라가 마지막 이름이 라인시트에 있을 때만 바꿔요.
  async function applyRenames(renames, cfg, valid) {
    if (!renames || !renames.length) return 0;
    const texts = await api.get({ type: 'text' });
    const byName = new Map();
    for (const t of texts) {
      const n = normName(t.content);
      if (!n || n.indexOf('_') < 0) continue;
      if (!byName.has(n)) byName.set(n, []);
      byName.get(n).push(t);
    }
    let changed = 0;
    const jobs = [];
    if (valid) {
      for (const [n, list] of byName) {
        if (valid.has(n)) continue;
        let k = n, nw = null;
        for (const rn of renames) if (normName(rn.old) === k) { k = normName(rn.new); nw = rn.new; }
        if (!nw || k === n || !valid.has(k)) continue;
        jobs.push({ list, rn: { new: nw } });
      }
    } else {
      for (const rn of renames) jobs.push({ list: byName.get(normName(rn.old)) || [], rn });
    }
    for (const { list, rn } of jobs) {
      for (const t of list) {
        const visible = strip(t.content);
        t.content = t.content.indexOf(visible) >= 0 ? t.content.replace(visible, rn.new) : '<p><strong>' + rn.new + '</strong></p>';
        try { await api.sync(t); changed++; } catch (e) { console.error(e); continue; }
        // 이름이 길어져 두 줄이 되면 한 줄로 다시 맞춰요.
        try {
          let m = await api.getById(t.id);
          const fs = (m.style && m.style.fontSize) || 36;
          if (m.height <= fs * 1.6) continue;
          const fc = cfg && cfg.frames && cfg.frames[m.parentId];
          if (fc && fc.kind === 'outfit' && m.groupId) {
            // 착장안: 칸 너비 안에서 한 줄이 되게 글씨를 줄이고 칸 가운데로 다시 맞춰요.
            const img = (await api.groupItems(await api.getById(m.groupId))).find((x) => x.type === 'image');
            if (img) { await snapToCell(await api.getById(img.id), cfg); continue; }
          }
          // 시즌 보드: 글씨 상자를 넓혀 한 줄로 (위쪽 가장자리는 그대로)
          const top = m.y - m.height / 2;
          let need = 0;
          for (const ch of strip(m.content)) need += /[\u1100-\u11ff\u3130-\u318f\uac00-\ud7a3]/.test(ch) ? fs * 0.75 : fs * 0.58;
          for (let k = 0; k < 4 && m.height > fs * 1.6; k++) {
            m.width = Math.ceil((need + fs * 0.8) * (1 + 0.12 * k));
            await api.sync(m);
            m = await api.getById(m.id);
          }
          m.y = top + m.height / 2;
          await api.sync(m);
        } catch (e) { console.error(e); }
      }
      if (list.length) { byName.delete(normName(rn.old)); byName.set(normName(rn.new), list); }
    }
    capCache.clear();
    return changed;
  }

  // 라인시트 목록: 구글 시트 연결이 있으면 시트에서 바로 읽고, 없거나 못 읽으면 패널에서 붙여 넣은 것을 써요.
  async function lineSheetFor(cfg, season) {
    if (cfg.sheetApi) {
      try { const items = await sheetLineSheet(cfg, false, season); if (items && items.length) return items; } catch (e) { console.error(e); }
    }
    const pasted = cfg.linesheets && cfg.linesheets[season];
    return pasted && pasted.items && pasted.items.length ? pasted.items : null;
  }
  // 라인시트 붙여넣기(엑셀/구글시트에서 복사한 표)를 [{ no, name, color }]로 바꿔요.
  // 제품명 칸과 컬러 칸을 머리글('Name', '제품명', 'Color', '컬러')로 찾고, 컬러가 'A/B/C'면 컬러마다 한 줄로 나눠요.
  function parseLineSheet(text) {
    const rows = String(text || '').split(/\r?\n/).map((l) => l.split('\t'));
    let ni = -1, ci = -1, pi = -1, start = 0;
    for (let r = 0; r < Math.min(rows.length, 5); r++) {
      const h = rows[r].map((x) => x.replace(/\s|:/g, '').toLowerCase());
      const n = h.findIndex((x) => x === 'name' || x === '제품명' || x === '상품명');
      const c = h.findIndex((x) => x === 'color' || x === '컬러' || x === '색상');
      if (n >= 0 && c >= 0) { ni = n; ci = c; pi = h.findIndex((x) => /productno|품번|스타일코드/.test(x)); start = r + 1; break; }
    }
    if (ni < 0) { ni = 1; ci = 3; pi = 0; } // 머리글이 없으면 B~E열(Product no., Name, 영문명, Color)을 복사한 것으로 봐요
    const out = [], seen = new Set();
    for (const row of rows.slice(start)) {
      const name = (row[ni] || '').trim();
      if (!name) continue;
      const colors = (row[ci] || '').split('/').map((x) => x.trim()).filter(Boolean);
      for (const color of (colors.length ? colors : [''])) {
        const key = normName(name) + '_' + color.toLowerCase();
        if (seen.has(key)) continue;
        seen.add(key);
        out.push({ no: pi >= 0 ? (row[pi] || '').trim() : '', name, color });
      }
    }
    return out;
  }
  // dry=true면 옮기지 않고 무엇이 어떻게 바뀔지만 알려 줘요. (plan)
  async function sortByLineSheet(frame, sheet, cfg, dry) {
    const plan = [];
    const pos = new Map(), basePos = new Map();
    sheet.forEach((it, k) => {
      const full = normName(it.name + (it.color ? '_' + it.color : ''));
      if (!pos.has(full)) pos.set(full, k);
      const b = normName(it.name);
      if (!basePos.has(b)) basePos.set(b, k);
    });
    const kids = (await getItems(frame.childrenIds)).filter((k) => k.x != null);
    const texts = kids.filter((k) => k.type === 'text');
    const prods = [];
    const claimed = new Set(); // 묶이지 않은 제품명은 한 제품만 가져가요
    const taken = new Set(); // 한 묶음에 사진이 둘 이상이면 한 제품으로 봐요 (두 번 옮기지 않게)
    for (const im of kids.filter((k) => k.type === 'image')) {
      if (taken.has(im.id)) continue;
      const bottom = im.y + im.height / 2;
      let members = [im];
      if (im.groupId) members = kids.filter((k) => k.groupId === im.groupId);
      // 묶이지 않은 사진은 묶이지 않은 제품명만 자기 것으로 봐요. (겹쳐 놓인 옆 제품의 제품명을 가져가지 않게)
      const cap = (im.groupId ? members.filter((t) => t.type === 'text') : texts.filter((t) => !t.groupId && !claimed.has(t.id) && Math.abs(t.x - im.x) < im.width * 0.6 && t.y > bottom - 20 && t.y < bottom + im.height * 0.5))
        .filter((t) => t.y > bottom - 20 && isCaptionText(strip(t.content))).sort((a, b) => a.y - b.y)[0];
      const name = cap ? strip(cap.content) : '';
      const n = normName(name);
      // 제품은 라인시트에 처음 나오는 순서대로, 같은 제품의 컬러는 흩어지지 않게 한데 모아서(컬러끼리는 라인시트 순서) 놓아요.
      const bn = baseName(name);
      let key = basePos.has(bn) ? basePos.get(bn) + (pos.has(n) ? pos.get(n) : 9e5) / 1e6 : Infinity;
      if (!im.groupId && cap) { members = [im, cap]; claimed.add(cap.id); }
      // 사진을 덮은 회색 '착장 사용' 덮개는 묶여 있지 않아도 제품과 같이 옮겨요.
      for (const k of kids) if (isCopyMark(k) && !members.includes(k) && Math.abs(k.x - im.x) < im.width * 0.3 && Math.abs(k.y - im.y) < im.height * 0.3) members.push(k);
      members.forEach((m) => { if (m.type === 'image') taken.add(m.id); });
      prods.push({ im, members, name, key, cur: im.y * 1e6 + im.x });
    }
    // '사진크기 참고용' 칸(사진이 아직 없는 제품 자리): 아래 제품명으로 어떤 제품인지 읽어서, 제품명과 묶어 사진 있는 제품처럼 같이 옮겨요.
    // 사진이 그 위에 이미 놓여 있으면 그 제품 묶음에 넣어서 같이 따라가게 해요.
    const isPh = (k) => k.type === 'shape' && /사진\s*크기\s*참고/.test(strip(k.content));
    // 참고용 칸 위에 얹어 둔, 아직 묶이지 않은 메모("BLACK (차콜아님)" 등)도 같이 묶어서 옮겨요.
    const looseOn = (ph) => texts.filter((t) => !t.groupId && !claimed.has(t.id) && ((t.style && t.style.fontSize) || 0) <= 60 &&
      Math.abs(t.x - ph.x) < ph.width / 2 && Math.abs(t.y - ph.y) < ph.height / 2 - 25);
    const claim = (list) => { list.forEach((t) => claimed.add(t.id)); return list; };
    for (const ph of kids.filter(isPh)) {
      if (prods.some((p) => p.members.includes(ph))) continue;
      const overs = prods.filter((p) => !p.placeholder && !p.members.some(isPh) && Math.abs(p.im.x - ph.x) < ph.width * 0.3 && Math.abs(p.im.y - ph.y) < ph.height * 0.3);
      // 여러 제품이 겹쳐 있으면, 참고용 칸처럼 아직 묶이지 않은 사진 쪽을 먼저 골라요.
      const over = overs.find((p) => !ph.groupId && !p.im.groupId) || overs[0];
      if (over) { over.members.push(ph, ...claim(looseOn(ph))); over.regroup = true; continue; }
      const bottom = ph.y + ph.height / 2;
      let members = ph.groupId ? kids.filter((k) => k.groupId === ph.groupId) : [ph];
      const cap = (ph.groupId ? members.filter((t) => t.type === 'text') : texts.filter((t) => !t.groupId && !claimed.has(t.id) && Math.abs(t.x - ph.x) < ph.width * 0.6 && t.y < bottom + ph.height * 0.5))
        .filter((t) => t.y > bottom - 20 && isCaptionText(strip(t.content))).sort((a, b) => a.y - b.y)[0];
      if (!cap) continue; // 제품명이 없는 참고용 칸은 그대로 둬요
      const name = strip(cap.content), n = normName(name), bn = baseName(name);
      const key = basePos.has(bn) ? basePos.get(bn) + (pos.has(n) ? pos.get(n) : 9e5) / 1e6 : Infinity;
      const regroup = !ph.groupId;
      const notes = claim(looseOn(ph));
      if (regroup) { members = [ph, cap]; claimed.add(cap.id); }
      members = members.concat(notes);
      prods.push({ im: ph, members, name, key, cur: ph.y * 1e6 + ph.x, regroup: regroup || notes.length > 0, placeholder: true });
    }
    // 이 보드 제품의 절반도 라인시트에 없으면 다른 시즌 보드로 보고 건드리지 않아요. (배치가 통째로 바뀌는 사고 방지)
    const hit = prods.filter((p) => isFinite(p.key)).length;
    if (!prods.length || hit < prods.length * 0.5) return { moved: 0, matched: hit, unmatched: prods.length - hit, skipped: true };
    const moveTo = async (p, tx, ty) => {
      const dx = tx - p.im.x, dy = ty - p.im.y;
      if (Math.abs(dx) < 3 && Math.abs(dy) < 3) return false;
      if (dry) return true;
      try {
        // 묶음은 지금 상태를 다시 읽어요. (그 사이 다른 사람이 풀었거나 다시 묶었을 수 있어요)
        const cur = await api.getById(p.im.id);
        if (cur.groupId) { try { await api.ungroup(await api.getById(cur.groupId)); } catch (e) { /* 이미 풀린 묶음 */ } }
        const live = [];
        for (const m0 of p.members) {
          let m = null;
          try { m = await api.getById(m0.id); } catch (e) { continue; } // 그 사이 지워진 요소는 건너뛰어요
          m.x += dx; m.y += dy; await api.sync(m); live.push(m);
        }
        if (live.length > 1) { try { await api.group(await getItems(live.map((m) => m.id))); } catch (e) { /* 묶지 못함 */ } }
        p.done = true;
        return true;
      } catch (e) { failed.push(p.name || '(제품명 없음)'); return false; } // 한 제품이 안 옮겨져도 나머지는 계속해요
    };
    const failed = [];
    // 자리는 그대로인데 묶음에 새로 넣을 것(참고용 칸 등)이 있는 제품은 묶기만 해요.
    const regroupRest = async () => {
      let n = 0;
      if (dry) return prods.filter((p) => p.regroup).length;
      for (const p of prods) {
        if (!p.regroup || p.done) continue;
        try {
          const gids = new Set();
          const live = [];
          for (const m0 of p.members) { try { const m = await api.getById(m0.id); live.push(m); if (m.groupId) gids.add(m.groupId); } catch (e) { /* 지워짐 */ } }
          for (const gid of gids) { try { await api.ungroup(await api.getById(gid)); } catch (e) { /* 이미 풀림 */ } }
          if (live.length > 1) { await api.group(await getItems(live.map((m) => m.id))); n++; }
        } catch (e) { failed.push(p.name || '(제품명 없음)'); }
      }
      return n;
    };
    const unmatchedNames = prods.filter((p) => !isFinite(p.key)).map((p) => p.name || '(제품명 없음)');
    // 카테고리 제목(아우터 / 니트 / 팬츠…)으로 나눠 배치해 둔 보드는 배치를 그대로 두고, 카테고리 안에서만 라인시트 순서로 다시 놓아요.
    const prodIds = new Set(prods.flatMap((p) => p.members.map((m) => m.id)));
    const heads = kids.filter((k) => k.type === 'text' && !prodIds.has(k.id) && ((k.style && k.style.fontSize) || 0) > 60 &&
      strip(k.content).length >= 2 && !/⭐|🟢|1f7e2/i.test(k.content || ''));
    if (heads.length >= 2) {
      const boxS = cfg.productBox || DEFAULTS.productBox;
      // 제품마다 "위쪽에 있고, 왼쪽 끝이 제품보다 왼쪽인 제목" 중 가장 아래 것을 그 제품의 카테고리로 봐요.
      const sections = new Map();
      for (const p of prods) {
        const cand = heads.filter((h) => h.y < p.im.y - p.im.height * 0.3 && h.x - (h.width || 0) / 2 <= p.im.x + p.im.width * 0.5);
        if (!cand.length) continue;
        const maxY = Math.max(...cand.map((h) => h.y));
        const h = cand.filter((q) => q.y > maxY - boxS.h * 0.5).sort((x, y) => y.x - x.x)[0]; // 같은 높이에 나란히 있으면 더 오른쪽(가까운) 제목
        if (!sections.has(h.id)) sections.set(h.id, []);
        sections.get(h.id).push(p);
      }
      const used = [...sections.values()].filter((l) => l.length);
      if (used.length >= 2) {
        const med = (arr, d) => { const s = arr.slice().sort((x, y) => x - y); return s.length ? s[Math.floor(s.length / 2)] : d; };
        let moved = 0, cats = 0, relaid = 0;
        const obstacles = kids.filter((k) => !prodIds.has(k.id) && k.type !== 'group' && k.type !== 'frame' && !heads.includes(k) && !/⭐|🟢|1f7e2/i.test(k.content || ''));
        for (const listAll of used) {
          // 라인시트에 없는 제품은 건드리지 않고 그 자리에 둬요. 라인시트에 있는 제품끼리만, 그 제품들이 놓여 있던 자리 안에서 순서를 바꿔요.
          const hasFixed = listAll.some((p) => !isFinite(p.key));
          const list = listAll.filter((p) => isFinite(p.key));
          if (list.length < 2) continue;
          // 지금 놓인 자리들(줄 단위, 왼쪽→오른쪽)
          const rows = [];
          for (const p of list.slice().sort((x, y) => x.im.y - y.im.y)) {
            const row = rows.find((r) => Math.abs(r.y - p.im.y) < boxS.h * 0.5);
            if (row) row.items.push(p); else rows.push({ y: p.im.y, items: [p] });
          }
          rows.forEach((r) => r.items.sort((x, y) => x.im.x - y.im.x));
          const slots = rows.flatMap((r) => r.items.map((p) => ({ x: p.im.x, y: p.im.y })));
          const reading = new Map(rows.flatMap((r) => r.items).map((p, k) => [p.im.id, k]));
          const order = list.slice().sort((x, y) => (x.key - y.key) || (reading.get(x.im.id) - reading.get(y.im.id)));
          // 같은 자리에 겹쳐 놓인 제품(정렬이 중간에 멈췄던 흔적 등)이 있으면 순서가 맞아도 다시 펼쳐 놓아요.
          const stacked = rows.some((r) => r.items.some((p, k) => k && p.im.x - r.items[k - 1].im.x < Math.min(p.im.width, r.items[k - 1].im.width) * 0.5));
          const inOrder = order.every((p, k) => reading.get(p.im.id) === k);
          let gappy = false; // 같은 제품의 컬러 사이가 비어 있으면(다른 컬러 간격의 1.5배 이상) 순서가 맞아도 다시 붙여 놓아요.
          {
            const sm = [];
            rows.forEach((r) => r.items.forEach((p, k) => { if (k && p.name && baseName(p.name) === baseName(r.items[k - 1].name)) sm.push(p.im.x - r.items[k - 1].im.x); }));
            const m = med(sm, 0);
            gappy = m > 0 && sm.some((d) => d > m * 1.5);
          }
          // 다른 제품(스타일) 사이는 반 칸쯤 띄워요. 붙어 있으면 순서가 맞아도 다시 놓아요.
          const STYLE_GAP = boxS.w * 0.5;
          {
            const sm = [], df = [];
            rows.forEach((r) => r.items.forEach((p, k) => { if (k) (p.name && baseName(p.name) === baseName(r.items[k - 1].name) ? sm : df).push(p.im.x - r.items[k - 1].im.x); }));
            const m = med(sm, boxS.w + 40);
            if (df.some((d) => d < m + STYLE_GAP * 0.8)) gappy = true;
          }
          if (!stacked && !gappy && inOrder) continue; // 이미 라인시트 순서
          cats++;
          // 같은 제품(컬러만 다른 것)끼리는 붙이고, 다른 제품 사이는 띄워서 다시 놓아 봐요. 줄 수가 늘어나면 원래 자리만 서로 바꿔요.
          const same = [], diff = [];
          rows.forEach((r) => r.items.forEach((p, k) => { if (k) (baseName(p.name) === baseName(r.items[k - 1].name) && p.name ? same : diff).push(p.im.x - r.items[k - 1].im.x); }));
          const s1 = med(same, boxS.w + 40), s2 = Math.max(med(diff, s1 + 200), s1 + STYLE_GAP);
          const left = Math.min(...list.map((p) => p.im.x - p.im.width / 2));
          let right = Math.max(...list.map((p) => p.im.x + p.im.width / 2));
          { // 줄 오른쪽에 빈 자리가 있으면 거기까지 써요 (다른 카테고리 제품·제목 앞, 보드 끝 앞까지)
            const inRow = (o) => rows.some((r) => Math.abs(o.y - r.y) < boxS.h * 0.6);
            const others = prods.filter((p) => !listAll.includes(p)).map((p) => p.im).concat(heads).filter((o) => inRow(o) && o.x > right);
            const lim = Math.min(frame.width - 150, ...others.map((o) => o.x - (o.width || 0) / 2 - 150));
            if (lim > right) right = lim;
          }
          // 제품 묶음 사이 간격을 원래대로 → 조금씩 좁혀 가며, 원래 줄 수 안에 들어가고 메모·스티커와 안 겹치는 배치를 찾아요.
          const fixedIms = listAll.filter((p) => !isFinite(p.key)).map((p) => p.im);
          const layout = (gap) => {
            const target = [];
            let row = 0, x = null, prev = null;
            for (let k = 0; k < order.length; k++) {
              const p = order[k], w = p.im.width;
              const sameStyle = prev && p.name && baseName(p.name) === baseName(prev.name);
              let nx = x === null ? left + w / 2 : x + (sameStyle ? s1 : gap);
              if (!sameStyle && x !== null) { // 새 제품 묶음이 이 줄에 다 안 들어가면 다음 줄로
                let n = 1; while (k + n < order.length && order[k + n].name && baseName(order[k + n].name) === baseName(p.name)) n++;
                if (nx + (n - 1) * s1 + w / 2 > right + 5 && left + w / 2 + (n - 1) * s1 + w / 2 <= right + 5) { row++; nx = left + w / 2; }
              }
              if (nx + w / 2 > right + 5) { row++; nx = left + w / 2; }
              // 그대로 두는 제품(라인시트에 없는 제품) 자리는 건너뛰고 그 옆부터 놓아요.
              for (let guard = 0; guard < 40 && row < rows.length; guard++) {
                const b = fixedIms.find((o) => Math.abs(o.y - rows[row].y) < boxS.h * 0.5 && Math.abs(o.x - nx) < ((o.width || 0) + w) / 2 + 20);
                if (!b) break;
                nx = b.x + Math.max(gap, ((b.width || 0) + w) / 2 + 40);
                if (nx + w / 2 > right + 5) { row++; nx = left + w / 2; }
              }
              target.push({ x: nx, row });
              x = nx; prev = p;
            }
            if (row >= rows.length) return null;
            const clash = target.some((t, k) => { const w = order[k].im.width, hgt = order[k].im.height, ty = rows[t.row].y;
              return obstacles.some((o) => Math.abs(o.x - t.x) < ((o.width || 0) + w) / 2 && Math.abs(o.y - ty) < ((o.height || 0) + hgt) / 2); });
            return clash ? null : target;
          };
          let target = null;
          for (const gap of [s2, (s1 + s2) / 2, s1 + 150, s1 + 80, s1 + 30]) { if (gap >= s1 && gap <= s2 + 1) { target = layout(gap); if (target) break; } }
          if (!target && stacked) { // 겹친 자리는 오른쪽으로 밀어서 펼쳐요. 그대로 두는 제품·메모·이름 없는 참고용 칸은 건너뛰어요.
            const memberIds = new Set(list.flatMap((p) => p.members.map((m) => m.id)));
            const blocks = obstacles.filter((o) => !memberIds.has(o.id) && (o.type === 'shape' || o.type === 'image' || o.type === 'sticky_note'))
              .concat(listAll.filter((p) => !isFinite(p.key)).map((p) => p.im));
            let k0 = 0;
            for (const r of rows) {
              for (let k = 1; k < r.items.length; k++) {
                const sl = slots[k0 + k], pv = slots[k0 + k - 1], w = r.items[k].im.width;
                if (sl.x - pv.x >= s1 * 0.6) continue;
                let nx = pv.x + s1;
                for (let guard = 0; guard < 40; guard++) {
                  const b = blocks.find((o) => Math.abs(o.y - r.y) < boxS.h * 0.5 && Math.abs(o.x - nx) < ((o.width || 0) + w) / 2);
                  if (!b) break;
                  nx = b.x + ((b.width || 0) + w) / 2 + 60;
                }
                sl.x = nx;
              }
              k0 += r.items.length;
            }
          }
          const fits = !!target;
          if (fits) relaid++;
          if (dry) plan.push({ head: strip((heads.find((h) => sections.get(h.id) === listAll) || {}).content), fits, before: rows.flatMap((r) => r.items).map((p) => p.name), after: order.map((p) => p.name) });
          for (let k = 0; k < order.length; k++) {
            const t = fits ? { x: target[k].x, y: rows[target[k].row].y } : slots[k];
            if (await moveTo(order[k], t.x, t.y)) moved++;
          }
        }
        const grouped = await regroupRest();
        return { moved, grouped, matched: hit, unmatched: prods.length - hit, unmatchedNames, failed, sections: used.length, sorted: cats, relaid, plan, unassigned: prods.length - used.reduce((n, l) => n + l.length, 0) };
      }
    }
    const box = cfg.productBox || DEFAULTS.productBox;
    if (unmatchedNames.length) {
      // 라인시트에 없는 제품이 섞여 있으면: 그 제품들은 그대로 두고, 라인시트에 있는 제품끼리만 지금 자리 안에서 순서를 바꿔요.
      const list = prods.filter((p) => isFinite(p.key));
      const rows = [];
      for (const p of list.slice().sort((x, y) => x.im.y - y.im.y)) {
        const row = rows.find((r) => Math.abs(r.y - p.im.y) < box.h * 0.5);
        if (row) row.items.push(p); else rows.push({ y: p.im.y, items: [p] });
      }
      rows.forEach((r) => r.items.sort((x, y) => x.im.x - y.im.x));
      const inOrder = rows.flatMap((r) => r.items);
      const slots = inOrder.map((p) => ({ x: p.im.x, y: p.im.y }));
      const reading = new Map(inOrder.map((p, k) => [p.im.id, k]));
      const order = list.slice().sort((x, y) => (x.key - y.key) || (reading.get(x.im.id) - reading.get(y.im.id)));
      let moved = 0;
      for (let k = 0; k < order.length; k++) if (await moveTo(order[k], slots[k].x, slots[k].y)) moved++;
      const grouped = await regroupRest();
      return { moved, grouped, matched: list.length, unmatched: unmatchedNames.length, unmatchedNames, failed, kept: true };
    }
    prods.sort((a, b) => (a.key - b.key) || (a.cur - b.cur));
    const CW = box.w + 160, CH = box.h + 260, M = 250;
    // 보드 위쪽에 적어 둔 제목·메모(제품명보다 큰 글씨)가 있으면 그 아래부터 놓아서 겹치지 않게 해요.
    const memberIds = new Set(prods.flatMap((p) => p.members.map((m) => m.id)));
    const notes = kids.filter((k) => (k.type === 'text' || k.type === 'sticky_note') && !memberIds.has(k.id) &&
      ((k.style && k.style.fontSize) || 0) > 60 && strip(k.content).length >= 2 && !/⭐|🟢|1f7e2/i.test(k.content || '') && k.y + (k.height || 0) / 2 < frame.height * 0.35);
    const TOPM = Math.max(350, ...notes.map((k) => k.y + (k.height || 0) / 2 + 200));
    const cols = Math.max(1, Math.floor((frame.width - M * 2) / CW));
    const needH = TOPM + Math.ceil(prods.length / cols) * CH + M;
    if (needH > frame.height) {
      const f = await api.getById(frame.id);
      const top = f.y - f.height / 2;
      f.height = needH; f.y = top + needH / 2;
      await api.sync(f);
    }
    let moved = 0;
    for (let k = 0; k < prods.length; k++) {
      const p = prods[k];
      const tx = M + CW * (k % cols) + CW / 2, ty = TOPM + CH * Math.floor(k / cols) + box.h / 2 + 20;
      if (!(await moveTo(p, tx, ty))) continue;
      moved++;
    }
    const grouped = await regroupRest();
    return { moved, grouped, matched: prods.filter((p) => isFinite(p.key)).length, unmatched: 0, unmatchedNames, failed };
  }

  // ---------- 표시 달기 ----------
  async function attachToFrame(newItem, img) {
    if (img.parentId && img.relativeTo === 'parent_top_left') {
      try {
        const f = await api.getById(img.parentId);
        if (f && f.type === 'frame') {
          // 다른 사람이 그 프레임을 선택하고 있으면 잠겨서 실패해요. 잠깐씩 기다렸다 몇 번 더 해 봐요.
          for (let k = 0; k < 4; k++) {
            try { await api.frameAdd(f, newItem); break; } catch (e) { if (k === 3) throw e; await new Promise((r) => setTimeout(r, 1500)); }
          }
        }
      } catch (e) { /* 끝내 못 붙이면 보드 위에 그대로 둬요. 다음 확인 때 프레임에 다시 붙여요 */ }
    }
  }

  async function addStar(o) {
    const r = o.r;
    const size = Math.max(120, Math.min(r.w, r.h) * 0.45);
    const t = await api.createText({
      content: '<p>' + STAR_CHAR + '</p>',
      x: r.l + size * 0.3,
      y: r.t + size * 0.3,
      width: size * 1.3,
      style: { fontSize: Math.round(size * 0.7), textAlign: 'center' },
    });
    await attachToFrame(t, o.item);
    return t;
  }

  // 새로 단 요소를 사진의 묶음(그룹)에 넣어, 사진을 옮기면 같이 따라가게 해요.
  async function joinGroup(img, item) {
    try {
      const im = await api.getById(img.id);
      if (im.groupId) {
        const g = await api.getById(im.groupId);
        const members = await api.groupItems(g);
        // 다른 제품 사진까지 묶인 그룹이면 건드리지 않아요.
        if (members.some((m) => m.type === 'image' && m.id !== im.id)) return false;
        await api.ungroup(g);
        await api.group(await getItems([...members.map((m) => m.id), item.id]));
      } else {
        await api.group(await getItems([im.id, item.id]));
      }
      return true;
    } catch (e) { return false; }
  }

  // 이전시즌 태그는 사진 윗선에 걸치게 달아요: 대부분은 사진 위에 겹치고 위로 조금 튀어나오게.
  // 사진 안으로 깊이 들어가지 않아서 넥라인 같은 디테일을 덜 가려요. 크기는 예전처럼 사진 너비의 11%.
  const prevTagFs = (w) => Math.max(36, Math.round(w * 0.11));
  function prevTagSpot(r, fs) {
    const h = fs * 1.43; // 글씨 상자 높이(한 줄)
    return { x: r.x, y: r.t + h * 0.15 }; // 위로 35%, 사진 안으로 65%
  }
  async function addPrevTag(o) {
    const r = o.r;
    const fs = prevTagFs(r.w);
    const spot = prevTagSpot(r, fs);
    const plain = tagOfRole(o.entry && o.entry.role) || PREV_TAG_PLAIN;
    const t = await api.createText({
      content: plain === PREV_TAG_PLAIN ? PREV_TAG_HTML : tagHtml(plain),
      x: spot.x,
      y: spot.y,
      width: tagWidth(plain, fs),
      style: { fontSize: fs, textAlign: 'center', color: plain === PREV_TAG_PLAIN ? PREV_TAG_COLOR : CARRY_TAG_COLOR, fontFamily: 'noto_sans' },
    });
    await attachToFrame(t, o.item);
    await joinGroup(o.item, t); // 이전시즌 태그는 사진과 묶어서 같이 움직여요
    return t;
  }

  // 이전시즌 태그를 떼요. 사진과 묶여 있으면 잠시 풀었다가 나머지를 다시 묶어요.
  async function removePrevTag(tag) {
    try {
      const t = await api.getById(tag.id);
      let rest = null;
      if (t.groupId) {
        const g = await api.getById(t.groupId);
        rest = (await api.groupItems(g)).filter((m) => m.id !== t.id);
        await api.ungroup(g);
      }
      await api.remove(await api.getById(tag.id));
      if (rest && rest.length > 1) await api.group(await getItems(rest.map((m) => m.id)));
      return true;
    } catch (e) { console.error(e); return false; }
  }

  // 이미 사진 위에 얹혀 있는 이전시즌 태그를 사진 위쪽 바깥으로 옮겨요. (그룹째 옮길 수 없어서 잠시 풀었다 다시 묶어요)
  async function movePrevTagAbove(img, tag) {
    const im = await api.getById(img.id);
    const r = { x: im.x, t: im.y - im.height / 2 };
    const fs = prevTagFs(im.width);
    const spot = prevTagSpot(r, fs);
    const t = await api.getById(tag.id);
    if (Math.abs(t.y - spot.y) < 3 && Math.abs(t.x - spot.x) < 3 && Math.round(t.style.fontSize) === fs) return false;
    let members = null, g = null;
    if (t.groupId) { g = await api.getById(t.groupId); members = await api.groupItems(g); await api.ungroup(g); }
    const t2 = await api.getById(tag.id);
    t2.style.fontSize = fs;
    t2.width = tagWidth(tagKind(strip(t2.content)) || PREV_TAG_PLAIN, fs);
    t2.x = spot.x; t2.y = spot.y;
    await api.sync(t2);
    if (members && members.length > 1) await api.group(await getItems(members.map((m) => m.id)));
    return true;
  }

  // 원본 캡션을 같은 글씨 모양으로, 사진 크기에 맞춰 사진 아래에 달고 사진과 묶습니다.
  async function addCaption(o) {
    if (!o.entry) return null;
    const cap = await sourceCaption(o.entry.sourceId);
    if (!cap || !cap.name) return null;
    const r = o.r;
    const style = { textAlign: cap.style.textAlign || 'center', fontSize: Math.max(8, Math.round(cap.relFs * r.w)) };
    if (cap.style.color) style.color = cap.style.color;
    if (cap.style.fontFamily) style.fontFamily = cap.style.fontFamily;
    const t = await api.createText({
      content: cap.content,
      x: r.x,
      y: r.y + cap.relDy * r.h,
      // 긴 제품명이 두 줄로 꺾이지 않도록 최소 사진 너비만큼은 확보합니다.
      width: Math.max(r.w, cap.relW * r.w),
      style,
    });
    await attachToFrame(t, o.item);
    if (!o.item.groupId) {
      try { await api.group([o.item, t]); } catch (e) { /* 묶지 못하면 그대로 둠 */ }
    }
    return t;
  }

  // ---------- 착장안 칸 가운데 맞추기 ----------
  // 흰 보드(프레임)에 깔린 격자 도형에서 칸 경계를 읽습니다.
  //   세로로 긴 사각형 = 세로줄(가로 경계), 프레임 너비만큼 긴 사각형 = 가로줄(세로 경계)
  // 격자가 없으면 칸 너비(colWidth)로 가로 경계만 만듭니다.
  const gridCache = new Map();
  async function gridOf(frame, colWidth) {
    if (gridCache.has(frame.id)) return gridCache.get(frame.id);
    const kids = await getItems(frame.childrenIds);
    // 격자가 잠겨 있지 않아서, 착장 열에 색을 채워도(하이라이트) 그대로 격자로 읽어요.
    let shapes = kids.filter((k) => k.type === 'shape' && k.x != null);
    for (const g of kids.filter((k) => k.type === 'group')) {
      const items = await api.groupItems(g);
      if (items.every((i) => i.type === 'shape')) shapes.push(...items.filter((i) => i.x != null));
    }
    shapes = [...new Map(shapes.map((q) => [q.id, q])).values()]; // 그룹 안 도형이 두 번 잡히지 않게
    // 격자는 칸 하나짜리 도형(칸 격자)이거나, 세로줄·가로줄 도형(줄 격자)이에요. 둘 다 읽어요.
    const small = shapes.filter((s) => s.width < frame.width * 0.5 && s.height < frame.height * 0.5);
    const need = small.length >= 30 ? 3 : 1; // 칸 격자면, 직접 그린 도형 하나가 줄을 만들지 않게 3개 이상 겹친 경계만
    const uniq = (list) => {
      const m = new Map();
      for (const r of list) { const k = Math.round(r[0] / 4) + ':' + Math.round(r[1] / 4); const e = m.get(k) || { r, n: 0 }; e.n++; m.set(k, e); }
      return [...m.values()].filter((e) => e.n >= need).map((e) => e.r).sort((a, b) => a[0] - b[0]);
    };
    const cols = uniq(shapes.filter((s) => s.width < frame.width * 0.5 && (need > 1 ? s.height < frame.height * 0.5 : s.height > frame.height * 0.5)).map((s) => [s.x - s.width / 2, s.x + s.width / 2]));
    const rows = uniq(shapes.filter((s) => s.height < frame.height * 0.5 && (need > 1 ? s.width < frame.width * 0.5 : s.width > frame.width * 0.8)).map((s) => [s.y - s.height / 2, s.y + s.height / 2]));
    const grid = { cols, rows };
    if (!cols.length) for (let x = 0; x < frame.width; x += colWidth) grid.cols.push([x, Math.min(x + colWidth, frame.width)]);
    gridCache.set(frame.id, grid);
    return grid;
  }

  // 붙여 넣은 사진(그룹이면 그룹 전체 = 사진 + 캡션 + 태그)을 사진이 놓인 칸의 정가운데로 옮깁니다.
  // 글씨 상자(제품명·태그·🟢)가 칸보다 넓어서 그룹이 칸 밖으로 나가면, 글씨 상자 너비를 줄이거나 안쪽으로 당겨 칸 안에 넣어요.
  async function snapToCell(img, cfg) {
    if (!img.parentId || img.relativeTo !== 'parent_top_left') return false;
    const frame = await api.getById(img.parentId);
    if (!frame || frame.type !== 'frame') return false;
    const grid = await gridOf(frame, cfg.colWidth);
    let members = [img];
    let group = null;
    if (img.groupId) {
      group = await api.getById(img.groupId);
      members = (await api.groupItems(group)).filter((m) => m.x != null);
    }
    // 겹쳐 깔린 도형(머리글 칸 등)이 있어도 사진이 들어 있는 가장 작은 칸을 고릅니다.
    const smallest = (list, v) => list.filter((c) => v >= c[0] && v < c[1]).sort((a, b) => (a[1] - a[0]) - (b[1] - b[0]))[0];
    const col = smallest(grid.cols, img.x);
    const row = smallest(grid.rows, img.y);
    if (!col) return false;
    const M = 10; // 칸 테두리와 띄울 여백
    const L = col[0] + M, R = col[1] - M, maxW = R - L;
    const isText = (m) => m.type === 'text';
    // 제품명 = 사진 아래쪽에 있는 글씨 (⭐·이전시즌·🟢 제외)
    const isCaption = (m) => isText(m) && m.y > img.y + img.height * 0.45 && !/⭐|이전시즌|1f7e2|🟢/i.test(m.content || '');
    const fsOf = (m) => (m.style && m.style.fontSize) || 36;
    const wrapped = (m) => m.height > fsOf(m) * 1.6;
    const bbox = (ms) => ({
      l: Math.min(...ms.map((m) => m.x - (m.width || 0) / 2)), r: Math.max(...ms.map((m) => m.x + (m.width || 0) / 2)),
      t: Math.min(...ms.map((m) => m.y - (m.height || 0) / 2)), b: Math.max(...ms.map((m) => m.y + (m.height || 0) / 2)),
    });
    const tooWide = members.some((m) => isText(m) && m.width > maxW + 1);
    const capWrapped = members.some((m) => isCaption(m) && wrapped(m));
    let bb = bbox(members);
    let dx = (col[0] + col[1]) / 2 - (bb.l + bb.r) / 2;
    let dy = row ? (row[0] + row[1]) / 2 - (bb.t + bb.b) / 2 : 0;
    const sticksOut = bb.r - bb.l > maxW + 1;
    if (!tooWide && !capWrapped && !sticksOut && Math.abs(dx) < 2 && Math.abs(dy) < 2) return false;

    // 그룹째 옮길 수 없어서 잠시 풀고, 고친 뒤 다시 묶습니다.
    if (group) await api.ungroup(group);
    let cur = await getItems(members.map((m) => m.id));
    // 글씨 상자 너비 바꾸기 (위쪽 가장자리는 그대로 두어 사진과 겹치지 않게)
    const setWidth = async (m, w) => {
      const top = m.y - m.height / 2;
      m.width = Math.max(10, Math.round(w));
      await api.sync(m);
      const chk = await api.getById(m.id);
      chk.y = top + chk.height / 2;
      await api.sync(chk);
      return chk;
    };
    // 제품명은 항상 한 줄: 칸 너비까지 넓혀 보고, 그래도 두 줄이면 한 줄이 될 때까지 글씨를 조금씩 줄여요.
    const oneLine = async (m) => {
      const top = m.y - m.height / 2;
      if (m.width > maxW + 1 || wrapped(m)) { m.width = maxW; await api.sync(m); m = await api.getById(m.id); }
      for (let k = 0; k < 12 && wrapped(m) && fsOf(m) > 16; k++) {
        m.style.fontSize = Math.max(16, Math.floor(fsOf(m) * 0.93));
        await api.sync(m);
        m = await api.getById(m.id);
      }
      m.y = top + m.height / 2;
      await api.sync(m);
      return m;
    };
    // 1) 칸보다 넓은 글씨 상자는 칸 너비로. 제품명은 한 줄로 맞춰요.
    for (let i = 0; i < cur.length; i++) {
      if (isCaption(cur[i]) && (cur[i].width > maxW + 1 || wrapped(cur[i]))) cur[i] = await oneLine(cur[i]);
      else if (isText(cur[i]) && cur[i].width > maxW + 1) cur[i] = await setWidth(cur[i], maxW);
    }
    // 2) 사진 기준으로 가운데 맞추기
    bb = bbox(cur);
    const imgNow = cur.find((m) => m.id === img.id) || img;
    dx = (col[0] + col[1]) / 2 - (bb.r - bb.l <= maxW ? (bb.l + bb.r) / 2 : imgNow.x);
    dy = row ? (row[0] + row[1]) / 2 - (bb.t + bb.b) / 2 : 0;
    for (const m of cur) { m.x += dx; m.y += dy; await api.sync(m); }
    // 3) 그래도 칸 밖으로 나간 글씨 상자는 안쪽으로 당기고, 안 되면 너비를 줄여요.
    for (let i = 0; i < cur.length; i++) {
      const m = cur[i];
      if (!isText(m)) continue;
      const over = Math.max(0, (m.x + m.width / 2) - R) - Math.max(0, L - (m.x - m.width / 2));
      if (Math.abs(over) < 1) continue;
      const fs = (m.style && m.style.fontSize) || 36;
      const slack = (m.width - fs * 1.6) / 2; // 글자 하나 들어갈 만큼은 남겨요
      if (isCaption(m)) { m.x -= over; await api.sync(m); continue; } // 제품명은 줄이면 두 줄이 되므로 안쪽으로 당겨요
      if (slack > Math.abs(over)) {
        cur[i] = await setWidth(m, m.width - 2 * Math.abs(over)); // 가운데는 그대로 두고 양쪽을 줄여요
      } else { m.x -= over; await api.sync(m); }
    }
    if (group && members.length > 1) await api.group(await getItems(members.map((m) => m.id)));
    return true;
  }

  global.OutfitCore = {
    KINDS, ROLES, DEFAULTS, STAR_CHAR, PREV_TAG_PLAIN, CARRY_TAG_PLAIN, isTagText, SEASONS,
    strip, api, sleep, parseSeason, seasonOrder, getConfig, saveConfig, outfitSeasons, detectSeason,
    fingerprint, buildIndex, pmap, classify, scanOutfits, audit, nameOf,
    hasStar, hasTag, hasCaption, addStar, addPrevTag, joinGroup, movePrevTagAbove,
    normName, baseName, shootOrder, suggestFor, syncCopies, placeFromName, findByName, COPY_MARK, isCopyMark, removeMark,
    resetTitles: () => { titleCache.at = 0; }, resetGrid: (id) => { if (id) gridCache.delete(id); else gridCache.clear(); }, lineSheetFor, sheetLineSheet, sheetMarkUsed, sheetCall, sheetSync, sheetRenamesAll, applyRenames, removePrevTag, parseLineSheet, sortByLineSheet, kindFromTitle, addCaption, sourceCaption, outfitOrder, snapToCell, gridOf,
  };
})(window);
