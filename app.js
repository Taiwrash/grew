(() => {
  'use strict';
  const $ = (id) => document.getElementById(id);
  const audio = $('audio');
  const lyrics = $('lyrics');
  const card = document.querySelector('.card');

  const SPEEDS = [1, 1.25, 1.5, 0.75];
  const DAY_SIZE = 30;                       // words per daily set
  const INTERVALS = [0, 1, 2, 4, 8, 16, 32]; // spaced-repetition days per box
  const NEW_PER_DAY = 10;
  const KNOWN_BOX = 3;
  const RECALL_MS = 3000;

  // ================= State (stored on device) =================
  const STORE = 'gre-state-v1';
  const S = Object.assign(
    { cards: {}, days: {}, done: {}, mode: 'all', dayIdx: 0, recall: true, speed: 1, pos: 0,
      newDay: 0, newCount: 0, wotdDay: 0, wotdIdx: -1, wotdShown: 0, walk: null },
    JSON.parse(localStorage.getItem(STORE) || '{}')
  );
  if (localStorage.getItem('gre-pos')) { S.pos = +localStorage.getItem('gre-pos') || 0; localStorage.removeItem('gre-pos'); }
  if (localStorage.getItem('gre-speed')) { S.speed = +localStorage.getItem('gre-speed') || 1; localStorage.removeItem('gre-speed'); }
  let saveTimer = 0;
  const save = () => { clearTimeout(saveTimer); saveTimer = setTimeout(() => localStorage.setItem(STORE, JSON.stringify(S)), 250); };
  const saveNow = () => { clearTimeout(saveTimer); localStorage.setItem(STORE, JSON.stringify(S)); };
  window.addEventListener('pagehide', saveNow);

  const today = () => { const d = new Date(); return Math.floor((d.getTime() - d.getTimezoneOffset() * 60000) / 86400000); };

  let segments = []; // [start, end, text]
  let words = [];    // { w, pos, d, s, e, syn, ant, ex }
  let chunks = [];   // daily sets { a, b }

  const key = (i) => words[i].w.toLowerCase() + '@' + Math.round(words[i].s);
  const rec = (i) => S.cards[key(i)];
  const ensure = (i) => (S.cards[key(i)] ||= { b: 0, due: 0, star: false, seen: false, heard: false });
  const isStarred = (i) => !!(rec(i) && rec(i).star);
  const mastery = (i) => {
    const c = rec(i);
    if (!c) return 0;
    if (c.b >= KNOWN_BOX && !c.star) return 2;
    return c.seen || c.star || c.b > 0 ? 1 : 0;
  };

  // ---------- Activity, walk session & streak ----------
  const dayLog = () => (S.days[today()] ||= { l: 0, c: 0, q: 0 });
  function walkLog() {
    const d = today();
    if (!S.walk || S.walk.day !== d) {
      const unit = (S.walk && S.walk.unit) || 'km';
      S.walk = { day: d, sec: 0, heard: [], starred: [], distKm: null, unit };
    }
    return S.walk;
  }
  function noteWalkWord(i) {
    const w = walkLog();
    if (!w.heard.includes(i)) { w.heard.push(i); save(); }
  }
  function noteWalkStar(i, on) {
    const w = walkLog();
    const idx = w.starred.indexOf(i);
    if (on && idx < 0) w.starred.push(i);
    if (!on && idx >= 0) w.starred.splice(idx, 1);
  }
  const fmtWalkTime = (sec) => {
    const m = Math.round((sec || 0) / 60);
    if (m < 60) return `${m} min`;
    return `${Math.floor(m / 60)}h ${m % 60}m`;
  };
  const isActive = (d) => d && (d.l >= 180 || d.c >= 5 || d.q >= 1);
  function streak() {
    let n = 0, d = today();
    if (!isActive(S.days[d])) d -= 1;
    while (isActive(S.days[d])) { n++; d--; }
    return n;
  }
  function logActivity(type, amount) {
    const wasActive = isActive(S.days[today()]);
    dayLog()[type] += amount;
    save();
    if (!wasActive && isActive(S.days[today()])) toast(`${streak()}-day streak`);
  }

  // ---------- Helpers ----------
  const fmt = (t) => {
    t = Math.max(0, Math.floor(t || 0));
    const h = Math.floor(t / 3600), m = Math.floor((t % 3600) / 60), s = t % 60;
    return (h ? h + ':' + String(m).padStart(2, '0') : m) + ':' + String(s).padStart(2, '0');
  };
  const findIndex = (arr, t, get) => {
    let lo = 0, hi = arr.length - 1, ans = -1;
    while (lo <= hi) { const mid = (lo + hi) >> 1; if (get(arr[mid]) <= t) { ans = mid; lo = mid + 1; } else hi = mid - 1; }
    return ans;
  };
  const wordAt = (t) => findIndex(words, t + 0.2, (x) => x.s);
  const nextStart = (i) => (words[i + 1] ? words[i + 1].s : audio.duration || Infinity);
  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const shuffle = (a) => { for (let i = a.length - 1; i > 0; i--) { const j = (Math.random() * (i + 1)) | 0; [a[i], a[j]] = [a[j], a[i]]; } return a; };
  const buzz = (p) => { try { navigator.vibrate && navigator.vibrate(p); } catch (_) {} };

  let toastTimer = 0;
  function toast(msg) {
    const el = $('toast');
    el.textContent = msg;
    el.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove('show'), 1800);
  }

  // ================= Listen view =================
  let lineEls = [], curLine = -1, curWord = -2, userScrollUntil = 0, seeking = false;

  function renderLyrics() {
    const vocab = words.map((x) => x.w.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
    const re = vocab.length ? new RegExp(`\\b(${vocab.join('|')})\\b`, 'gi') : null;
    const frag = document.createDocumentFragment();
    lineEls = segments.map(([, , text], i) => {
      const p = document.createElement('p');
      p.className = 'line';
      p.dataset.i = i;
      p.innerHTML = re ? esc(text).replace(re, '<mark>$1</mark>') : esc(text);
      frag.appendChild(p);
      return p;
    });
    lyrics.appendChild(frag);
  }

  function showWord(i, force) {
    if (i === curWord && !force) return;
    const changed = i !== curWord;
    curWord = i;
    const x = words[i];
    $('word').textContent = x ? x.w : 'GRE Words';
    $('pos').textContent = x ? x.pos || '' : '';
    $('meaning').textContent = x ? x.d : 'Press play. Each word and its meaning appears here as you listen.';
    $('count').textContent = words.length ? `${Math.max(i + 1, 0)} / ${words.length}` : '–';
    $('starBtn').hidden = !x;
    $('starBtn').setAttribute('aria-pressed', x && isStarred(i) ? 'true' : 'false');
    if (changed) {
      card.classList.remove('swap');
      void card.offsetWidth;
      card.classList.add('swap');
      if (x && !audio.paused && !clip) {
        const c = ensure(i);
        if (!c.heard) { c.heard = true; save(); }
        noteWalkWord(i);
      }
    }
    updateMediaSession();
  }

  function showLine(i, force) {
    if (i === curLine && !force) return;
    if (lineEls[curLine]) lineEls[curLine].classList.remove('on');
    const from = Math.max(Math.min(i, curLine), 0), to = Math.max(i, curLine);
    for (let k = from; k <= to && k < lineEls.length; k++) lineEls[k].classList.toggle('past', k < i);
    curLine = i;
    const el = lineEls[i];
    if (!el) return;
    el.classList.add('on');
    if (Date.now() > userScrollUntil && !document.hidden && currentView === 'listen') {
      lyrics.scrollTo({ top: el.offsetTop - lyrics.clientHeight * 0.38, behavior: force ? 'auto' : 'smooth' });
    }
  }

  function sync(force) {
    const t = audio.currentTime;
    guard(t);
    if (!seeking && audio.duration) {
      $('seek').value = Math.round((audio.currentTime / audio.duration) * 1000);
      $('cur').textContent = fmt(audio.currentTime);
    }
    if (!document.hidden || force) showLine(findIndex(segments, audio.currentTime + 0.15, (x) => x[0]), force);
    showWord(wordAt(audio.currentTime));
  }

  let raf = 0;
  const loop = () => { sync(); raf = audio.paused ? 0 : requestAnimationFrame(loop); };

  // ================= Playback engine (modes, loop, clips, review) =================
  let clip = null;        // { end, restore: { t, paused } }
  let loopIdx = -1;
  let review = null;      // { list, pos, phase: 'word' | 'pause' | 'rest' }
  let recallTimer = 0;
  let appPaused = false;  // pause triggered by recall pause, not the user

  function guard(t) {
    if (clip) { if (t >= clip.end) endClip(); return; }

    if (loopIdx >= 0) {
      const w = words[loopIdx], end = nextStart(loopIdx);
      if (t < w.s - 2 || t > end + 1) setLoop(-1);        // user moved elsewhere
      else if (t >= end - 0.1) { audio.currentTime = Math.max(0, w.s - 0.3); return; }
    }

    if (S.mode === 'day' && chunks[S.dayIdx]) {
      if (!audio.paused && t >= chunkEnd(S.dayIdx) && t < chunkEnd(S.dayIdx) + 3) finishDay();
      else if (!audio.paused && (t < chunkStart(S.dayIdx) - 1 || t > chunkEnd(S.dayIdx) + 3)) {
        // user jumped outside today's set: follow them
        const k = Math.max(0, Math.floor(Math.max(wordAt(t), 0) / DAY_SIZE));
        if (k !== S.dayIdx) { S.dayIdx = k; save(); updateModeLabel(); }
      }
    }

    if (S.mode === 'review' && review && review.list.length && !audio.paused) {
      const i = review.list[review.pos], w = words[i];
      if (t < w.s - 2 || t > nextStart(i) + 1) { resyncReview(t); return; }
      if (review.phase === 'word' && t >= w.e + 0.25) {
        if (S.recall) {
          review.phase = 'pause';
          appPaused = true;
          audio.pause();
          clearTimeout(recallTimer);
          recallTimer = setTimeout(() => { review.phase = 'rest'; audio.play().catch(() => {}); }, RECALL_MS);
          return;
        }
        review.phase = 'rest';
      }
      if (t >= nextStart(i) - 0.15) {
        review.pos++;
        if (review.pos >= review.list.length) {
          review.pos = 0;
          audio.pause();
          audio.currentTime = Math.max(0, words[review.list[0]].s - 0.3);
          review.phase = 'word';
          toast('Review complete ✓');
          buzz([60, 60, 60]);
          return;
        }
        review.phase = 'word';
        audio.currentTime = Math.max(0, words[review.list[review.pos]].s - 0.3);
      }
    }
  }

  // ----- clips (used by cards, quiz, word of the day) -----
  function playClip(i) {
    if (!words[i]) return;
    const restore = clip ? clip.restore : { t: audio.currentTime, paused: audio.paused };
    clip = { end: nextStart(i) - 0.1, restore };
    audio.currentTime = Math.max(0, words[i].s - 0.3);
    audio.play().catch(() => {});
  }
  function endClip() {
    const r = clip.restore;
    clip = null;
    audio.pause();
    audio.currentTime = r.t;
    if (!r.paused) audio.play().catch(() => {});
  }

  // ----- loop -----
  function setLoop(i) {
    loopIdx = i;
    $('loopBtn').setAttribute('aria-pressed', i >= 0 ? 'true' : 'false');
  }
  $('loopBtn').addEventListener('click', () => {
    if (loopIdx >= 0) { setLoop(-1); toast('Loop off'); return; }
    const i = wordAt(audio.currentTime);
    if (i < 0) return;
    setLoop(i);
    toast(`Looping “${words[i].w}”`);
  });

  // ----- daily sets -----
  function buildChunks() {
    chunks = [];
    for (let a = 0; a < words.length; a += DAY_SIZE) chunks.push({ a, b: Math.min(words.length, a + DAY_SIZE) - 1 });
  }
  const chunkStart = (k) => (k === 0 ? 0 : Math.max(0, words[chunks[k].a].s - 1));
  const chunkEnd = (k) => { const nb = chunks[k].b + 1; return words[nb] ? words[nb].s - 0.3 : audio.duration || Infinity; };
  const currentDay = () => { for (let k = 0; k < chunks.length; k++) if (!S.done[k]) return k; return chunks.length - 1; };
  const dayRange = (k) => `${words[chunks[k].a].w} → ${words[chunks[k].b].w}`;

  function startDay(k, play = true) {
    stopReview();
    setLoop(-1);
    S.mode = 'day';
    S.dayIdx = k;
    save();
    updateModeLabel();
    seekTo(chunkStart(k));
    if (play) audio.play().catch(() => {});
  }
  function finishDay() {
    const k = S.dayIdx;
    audio.pause();
    S.done[k] = true;
    buzz([80, 60, 80]);
    toast(`Day ${k + 1} complete`);
    if (k + 1 < chunks.length) { S.dayIdx = k + 1; seekTo(chunkStart(k + 1)); }
    save();
    updateModeLabel();
  }

  // ----- starred review -----
  const starredList = () => words.map((_, i) => i).filter(isStarred);
  function startReview() {
    const list = starredList();
    if (!list.length) { toast('Star some words first ★'); return false; }
    setLoop(-1);
    S.mode = 'review';
    review = { list, pos: 0, phase: 'word' };
    save();
    updateModeLabel();
    seekTo(Math.max(0, words[list[0]].s - 0.3));
    audio.play().catch(() => {});
    return true;
  }
  function stopReview() { review = null; clearTimeout(recallTimer); }
  function resyncReview(t) {
    if (!review) return;
    review.list = starredList();
    if (!review.list.length) { setMode('all'); return; }
    let p = review.list.findIndex((i) => words[i].s - 1 > t);
    if (p < 0) p = 0;
    const prev = p - 1 >= 0 ? review.list[p - 1] : -1;
    if (prev >= 0 && t >= words[prev].s - 1 && t < nextStart(prev)) { review.pos = p - 1; review.phase = 'rest'; return; }
    review.pos = p;
    review.phase = 'word';
    audio.currentTime = Math.max(0, words[review.list[p]].s - 0.3);
  }

  function setMode(m) {
    if (m === 'day') return startDay(S.mode === 'day' ? S.dayIdx : currentDay());
    if (m === 'review') return startReview();
    stopReview();
    S.mode = 'all';
    save();
    updateModeLabel();
  }

  function updateModeLabel() {
    const btn = $('modeBtn');
    let label = 'All words';
    if (S.mode === 'day' && chunks[S.dayIdx]) label = `Day ${S.dayIdx + 1} · ${dayRange(S.dayIdx)}`;
    if (S.mode === 'review') label = `Starred review · ${starredList().length}`;
    $('modeLabel').textContent = label;
    btn.classList.toggle('special', S.mode !== 'all');
  }

  // ----- stars (screen + headphone double-press) -----
  function toggleStar(i, forceOn) {
    if (i < 0 || !words[i]) return;
    const c = ensure(i);
    c.star = forceOn ? true : !c.star;
    if (c.star) { c.due = Math.min(c.due || today(), today()); }
    noteWalkStar(i, c.star);
    save();
    const b = $('starBtn');
    if (i === curWord) {
      b.setAttribute('aria-pressed', c.star ? 'true' : 'false');
      b.classList.remove('pop'); void b.offsetWidth; b.classList.add('pop');
    }
    buzz(c.star ? 40 : 15);
    toast(c.star ? `★ ${words[i].w}` : `Unstarred ${words[i].w}`);
    updateMediaSession();
    updateModeLabel();
    updateCardsDot();
  }
  $('starBtn').addEventListener('click', () => toggleStar(curWord));

  // ================= Media Session =================
  function updateMediaSession() {
    if (!('mediaSession' in navigator)) return;
    const x = words[curWord];
    navigator.mediaSession.metadata = new MediaMetadata({
      title: x ? (isStarred(curWord) ? '★ ' : '') + x.w : 'GRE Words',
      artist: x ? x.d : 'GRE vocabulary',
      album: 'GRE Words',
      artwork: [
        { src: 'icon-192.png', sizes: '192x192', type: 'image/png' },
        { src: 'icon-512.png', sizes: '512x512', type: 'image/png' },
      ],
    });
  }
  function updatePosition() {
    if (!('mediaSession' in navigator) || !audio.duration || !navigator.mediaSession.setPositionState) return;
    try { navigator.mediaSession.setPositionState({ duration: audio.duration, playbackRate: audio.playbackRate, position: Math.min(audio.currentTime, audio.duration) }); } catch (_) {}
  }
  let lastRemotePause = 0;
  function setupMediaSession() {
    if (!('mediaSession' in navigator)) return;
    const set = (a, fn) => { try { navigator.mediaSession.setActionHandler(a, fn); } catch (_) {} };
    set('play', () => {
      // Pause → play within 0.9 s from headphones / lock screen = star the current word
      if (Date.now() - lastRemotePause < 900) toggleStar(wordAt(audio.currentTime), true);
      userPlay();
    });
    set('pause', () => { lastRemotePause = Date.now(); userPause(); });
    set('previoustrack', prevWord);
    set('nexttrack', nextWord);
    set('seekbackward', (e) => seekTo(audio.currentTime - (e.seekOffset || 10)));
    set('seekforward', (e) => seekTo(audio.currentTime + (e.seekOffset || 10)));
    set('seekto', (e) => seekTo(e.seekTime));
  }

  // ================= Controls =================
  function seekTo(t, manual) {
    audio.currentTime = Math.max(0, Math.min(t, audio.duration || t));
    if (manual && S.mode === 'review') resyncReview(audio.currentTime);
    sync(true);
    updatePosition();
  }
  function userPlay() {
    if (review && review.phase === 'pause') { clearTimeout(recallTimer); review.phase = 'rest'; }
    audio.play().catch(() => {});
  }
  function userPause() {
    clearTimeout(recallTimer);
    if (appPaused) {
      // already paused by recall pause: just reflect it in the UI
      appPaused = false;
      if (review) review.phase = 'rest';
      setPausedUI();
      return;
    }
    audio.pause();
  }
  function setPausedUI() {
    document.body.classList.remove('playing');
    $('playBtn').setAttribute('aria-label', 'Play');
    if ('mediaSession' in navigator) navigator.mediaSession.playbackState = 'paused';
  }
  const toggle = () => (audio.paused && !appPaused ? userPlay() : userPause());

  function prevWord() {
    if (S.mode === 'review' && review && review.list.length) {
      const i = review.list[review.pos];
      if (audio.currentTime - words[i].s < 2.5) review.pos = Math.max(0, review.pos - 1);
      review.phase = 'word';
      return seekTo(words[review.list[review.pos]].s - 0.3);
    }
    const t = audio.currentTime, i = wordAt(t);
    let target = i >= 0 && t - words[i].s > 2.5 ? i : i - 1;
    if (S.mode === 'day' && chunks[S.dayIdx]) target = Math.max(target, chunks[S.dayIdx].a);
    if (loopIdx >= 0 && target >= 0) setLoop(target);
    seekTo(target >= 0 ? words[target].s - 0.2 : 0);
  }
  function nextWord() {
    if (S.mode === 'review' && review && review.list.length) {
      if (review.pos + 1 >= review.list.length) return;
      review.pos++;
      review.phase = 'word';
      return seekTo(words[review.list[review.pos]].s - 0.3);
    }
    const i = wordAt(audio.currentTime);
    if (S.mode === 'day' && chunks[S.dayIdx] && i + 1 > chunks[S.dayIdx].b) return finishDay();
    if (!words[i + 1]) return;
    if (loopIdx >= 0) setLoop(i + 1);
    seekTo(words[i + 1].s - 0.2);
  }

  $('playBtn').addEventListener('click', toggle);
  $('prevBtn').addEventListener('click', prevWord);
  $('nextBtn').addEventListener('click', nextWord);
  $('speedBtn').addEventListener('click', () => {
    applySpeed(SPEEDS[(SPEEDS.indexOf(audio.playbackRate) + 1) % SPEEDS.length]);
    S.speed = audio.playbackRate;
    save();
  });
  function applySpeed(r) {
    audio.playbackRate = r;
    audio.defaultPlaybackRate = r;
    $('speedBtn').textContent = r + '×';
    updatePosition();
  }

  const seek = $('seek');
  seek.addEventListener('input', () => { seeking = true; $('cur').textContent = fmt((seek.value / 1000) * (audio.duration || 0)); });
  seek.addEventListener('change', () => { seeking = false; seekTo((seek.value / 1000) * (audio.duration || 0), true); });

  lyrics.addEventListener('click', (e) => {
    const p = e.target.closest('.line');
    if (!p) return;
    userScrollUntil = 0;
    seekTo(segments[+p.dataset.i][0], true);
    if (audio.paused) userPlay();
  });
  const pauseFollow = () => { userScrollUntil = Date.now() + 3500; };
  lyrics.addEventListener('wheel', pauseFollow, { passive: true });
  lyrics.addEventListener('touchmove', pauseFollow, { passive: true });

  // ----- sheets -----
  document.querySelectorAll('dialog').forEach((d) => {
    d.addEventListener('click', (e) => { if (e.target === d || e.target.closest('[data-close]')) d.close(); });
  });

  const sheet = $('sheet');
  function renderList() {
    $('list').innerHTML = words.map((x, i) =>
      `<li><button type="button" data-i="${i}" class="${i === curWord ? 'on' : ''}"><i class="m${mastery(i)}"></i><span class="w">${esc(x.w)}</span>${isStarred(i) ? '<span class="s">★</span>' : ''}<span class="t">${fmt(x.s)}</span></button></li>`
    ).join('');
  }
  $('countBtn').addEventListener('click', () => {
    renderList();
    $('filter').value = '';
    sheet.showModal();
    const on = sheet.querySelector('.on');
    if (on) on.scrollIntoView({ block: 'center' });
  });
  $('list').addEventListener('click', (e) => {
    const b = e.target.closest('button[data-i]');
    if (!b) return;
    seekTo(words[+b.dataset.i].s - 0.2, true);
    sheet.close();
    if (audio.paused) userPlay();
  });
  $('filter').addEventListener('input', (e) => {
    const q = e.target.value.trim().toLowerCase();
    sheet.querySelectorAll('.list li').forEach((li) => { li.hidden = q && !li.textContent.toLowerCase().includes(q); });
  });

  const modeSheet = $('modeSheet');
  $('modeBtn').addEventListener('click', () => {
    const k = S.mode === 'day' ? S.dayIdx : currentDay();
    $('modeDayTitle').textContent = `Day ${k + 1} of ${chunks.length}`;
    $('modeDaySub').textContent = `${dayRange(k)} · ${chunks[k].b - chunks[k].a + 1} words`;
    const n = starredList().length;
    $('modeReviewSub').textContent = n ? `${n} starred word${n > 1 ? 's' : ''}, back to back` : 'Star words to build this list';
    $('recallToggle').checked = S.recall;
    modeSheet.querySelectorAll('.mode-opt').forEach((b) => b.classList.toggle('on', b.dataset.mode === S.mode));
    modeSheet.showModal();
  });
  modeSheet.querySelectorAll('.mode-opt').forEach((b) =>
    b.addEventListener('click', () => { setMode(b.dataset.mode); modeSheet.close(); })
  );
  $('recallToggle').addEventListener('change', (e) => { S.recall = e.target.checked; save(); });

  // ----- audio events -----
  let lastTick = 0;
  audio.addEventListener('play', () => {
    appPaused = false;
    document.body.classList.add('playing');
    $('playBtn').setAttribute('aria-label', 'Pause');
    if (!raf) raf = requestAnimationFrame(loop);
    if (!clip && curWord >= 0 && words[curWord]) noteWalkWord(curWord);
    if ('mediaSession' in navigator) navigator.mediaSession.playbackState = 'playing';
    updatePosition();
  });
  audio.addEventListener('pause', () => {
    lastTick = 0;
    if (appPaused) return; // recall pause: keep "playing" look
    setPausedUI();
    if (!clip) { S.pos = audio.currentTime; save(); }
  });
  audio.addEventListener('timeupdate', () => {
    const now = performance.now();
    if (!audio.paused && !clip && lastTick) {
      const dt = Math.min((now - lastTick) / 1000, 1);
      const d = dayLog();
      const before = isActive(d);
      d.l += dt * audio.playbackRate;
      walkLog().sec += dt;
      if (!before && isActive(d)) toast(`${streak()}-day streak`);
    }
    lastTick = audio.paused ? 0 : now;
    if (document.hidden || !raf) sync();
  });
  audio.addEventListener('ratechange', updatePosition);
  audio.addEventListener('loadedmetadata', () => {
    $('dur').textContent = fmt(audio.duration);
    const qp = parseFloat(new URLSearchParams(location.search).get('t'));
    const saved = qp >= 0 ? qp : S.pos;
    if (saved > 0 && saved < audio.duration - 5) audio.currentTime = saved;
    if (S.mode === 'day' && chunks[S.dayIdx]) {
      const t = audio.currentTime;
      if (t < chunkStart(S.dayIdx) - 1 || t >= chunkEnd(S.dayIdx)) audio.currentTime = chunkStart(S.dayIdx);
    }
    if (S.mode === 'review') {
      const list = starredList();
      if (list.length) { review = { list, pos: 0, phase: 'word' }; resyncReview(audio.currentTime); } else setMode('all');
    }
    sync(true);
    updatePosition();
  });
  setInterval(() => { if (!audio.paused && !clip) { S.pos = audio.currentTime; save(); } }, 5000);

  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) { userScrollUntil = 0; sync(true); if (!audio.paused && !raf) raf = requestAnimationFrame(loop); }
    else saveNow();
  });

  document.addEventListener('keydown', (e) => {
    if (e.target.tagName === 'INPUT' || document.querySelector('dialog[open]')) return;
    if (currentView === 'cards') {
      if (e.code === 'Space') { e.preventDefault(); revealCard(); }
      if (e.code === 'ArrowRight') gradeCard(true);
      if (e.code === 'ArrowLeft') gradeCard(false);
      return;
    }
    if (currentView !== 'listen') return;
    if (e.code === 'Space') { e.preventDefault(); toggle(); }
    if (e.code === 'ArrowRight') nextWord();
    if (e.code === 'ArrowLeft') prevWord();
    if (e.key === 's') toggleStar(curWord);
  });

  // ================= Tabs =================
  let currentView = 'listen';
  document.querySelectorAll('.tab').forEach((t) => t.addEventListener('click', () => showView(t.dataset.view)));
  function showView(v) {
    currentView = v;
    document.querySelectorAll('.tab').forEach((t) => t.classList.toggle('on', t.dataset.view === v));
    document.querySelectorAll('.view').forEach((el) => { el.hidden = el.id !== 'view-' + v; });
    if (v === 'listen') { userScrollUntil = 0; sync(true); }
    if (v === 'cards' && !queue.length) startCards();
    if (v === 'progress') renderProgress();
  }

  // ================= Flashcards (spaced repetition) =================
  let queue = [], revealed = false;
  function dueCount() {
    const d = today();
    let n = 0;
    for (let i = 0; i < words.length; i++) { const c = rec(i); if (c && ((c.seen && c.due <= d) || (c.star && !c.seen))) n++; }
    return n;
  }
  function updateCardsDot() { $('cardsDot').hidden = dueCount() === 0; }

  function startCards(extraNew = 0) {
    const d = today();
    if (S.newDay !== d) { S.newDay = d; S.newCount = 0; }
    const due = [], starredNew = [];
    words.forEach((_, i) => {
      const c = rec(i);
      if (!c) return;
      if (c.seen && c.due <= d) due.push(i);
      else if (c.star && !c.seen) starredNew.push(i);
    });
    due.sort((a, b) => rec(a).due - rec(b).due);
    const allowance = Math.max(0, NEW_PER_DAY - S.newCount) + extraNew;
    const fresh = [];
    if (allowance > 0) {
      const taken = new Set([...due, ...starredNew]);
      const heard = words.map((_, i) => i).filter((i) => !taken.has(i) && rec(i) && rec(i).heard && !rec(i).seen);
      const start = chunks[currentDay()] ? chunks[currentDay()].a : 0;
      const ordered = [...heard];
      for (let i = start; i < words.length && ordered.length < allowance + heard.length; i++) {
        if (!taken.has(i) && !(rec(i) && rec(i).seen) && !ordered.includes(i)) ordered.push(i);
      }
      fresh.push(...ordered.slice(0, allowance));
    }
    queue = [...due, ...starredNew, ...fresh];
    if (extraNew) S.newCount = Math.max(0, S.newCount - extraNew);
    save();
    showCard();
  }

  function showCard() {
    const has = queue.length > 0;
    $('deck').hidden = !has;
    $('grade').hidden = !has;
    $('cardsEmpty').hidden = has;
    $('cardsLeft').textContent = has ? `${queue.length} left` : '';
    updateCardsDot();
    if (!has) {
      const k = streak();
      $('cardsEmptySub').textContent = k ? `${k}-day streak. Come back tomorrow, or learn a few more.` : 'Come back tomorrow, or learn a few more.';
      return;
    }
    const i = queue[0], x = words[i];
    revealed = false;
    const f = $('flash');
    f.classList.remove('out-left', 'out-right', 'in');
    f.style.transform = '';
    void f.offsetWidth;
    f.classList.add('in');
    $('flashHint').textContent = isStarred(i) ? '★ Starred · tap to reveal' : 'Tap to reveal';
    $('flashWord').textContent = x.w;
    $('flashPos').textContent = x.pos || '';
    $('flashMeaning').textContent = x.d;
    $('flashEx').textContent = x.ex ? `“${x.ex}”` : '';
    $('flashNyms').innerHTML =
      (x.syn && x.syn.length ? `<dt>Similar</dt><dd>${esc(x.syn.join(', '))}</dd>` : '') +
      (x.ant && x.ant.length ? `<dt>Opposite</dt><dd>${esc(x.ant.join(', '))}</dd>` : '');
    $('flashBack').hidden = true;
  }
  function revealCard() {
    if (!queue.length) return;
    revealed = !revealed;
    $('flashBack').hidden = !revealed;
    $('flashHint').textContent = revealed ? 'Swipe → got it · ← again' : 'Tap to reveal';
  }
  function gradeCard(good) {
    if (!queue.length) return;
    const i = queue.shift();
    const c = ensure(i);
    const d = today();
    if (!c.seen) { c.seen = true; S.newCount++; }
    if (good) {
      c.b = Math.min(c.b + 1, INTERVALS.length - 1);
      c.due = d + INTERVALS[c.b];
      if (c.b >= KNOWN_BOX) c.star = false;
    } else {
      c.b = 0;
      c.due = d;
      c.star = true;
      queue.push(i); // see it again this session
    }
    logActivity('c', 1);
    const f = $('flash');
    f.classList.add(good ? 'out-right' : 'out-left');
    buzz(good ? 20 : [20, 40, 20]);
    setTimeout(showCard, 220);
  }

  (function swipe() {
    const f = $('flash');
    let x0 = 0, y0 = 0, dx = 0, active = false;
    f.addEventListener('pointerdown', (e) => {
      if (e.target.closest('button')) return;
      active = true; x0 = e.clientX; y0 = e.clientY; dx = 0;
      f.classList.add('dragging');
    });
    f.addEventListener('pointermove', (e) => {
      if (!active) return;
      dx = e.clientX - x0;
      if (Math.abs(dx) > Math.abs(e.clientY - y0)) f.style.transform = `translateX(${dx}px) rotate(${dx / 20}deg)`;
    });
    const end = () => {
      if (!active) return;
      active = false;
      f.classList.remove('dragging');
      if (dx > 90) gradeCard(true);
      else if (dx < -90) gradeCard(false);
      else { f.style.transform = ''; if (Math.abs(dx) < 8) revealCard(); }
    };
    f.addEventListener('pointerup', end);
    f.addEventListener('pointercancel', () => { active = false; f.classList.remove('dragging'); f.style.transform = ''; });
  })();
  $('flashHear').addEventListener('click', () => queue.length && playClip(queue[0]));
  $('againBtn').addEventListener('click', () => gradeCard(false));
  $('gotBtn').addEventListener('click', () => gradeCard(true));
  $('moreCardsBtn').addEventListener('click', () => startCards(10));

  // ================= Quiz =================
  let quiz = null;
  function quizPool() {
    const known = [], fresh = [];
    words.forEach((_, i) => { const c = rec(i); (c && (c.seen || c.heard || c.star) ? known : fresh).push(i); });
    const pool = shuffle(known).slice(0, 10);
    if (pool.length < 10) {
      const k = currentDay();
      const near = fresh.filter((i) => i < (chunks[k] ? chunks[k].b + 1 : DAY_SIZE));
      pool.push(...shuffle(near.length >= 10 - pool.length ? near : fresh).slice(0, 10 - pool.length));
    }
    return shuffle(pool);
  }
  function startQuiz() {
    quiz = { items: quizPool(), n: 0, score: 0, missed: [] };
    $('quizStart').hidden = true;
    $('quizDone').hidden = true;
    $('quizQ').hidden = false;
    askQuestion();
  }
  function askQuestion() {
    const i = quiz.items[quiz.n], x = words[i];
    const type = Math.random() < 0.5 ? 'w2d' : 'd2w';
    const samePos = words.map((_, j) => j).filter((j) => j !== i && words[j].pos === x.pos && words[j].w !== x.w);
    const others = shuffle(samePos.length >= 3 ? samePos : words.map((_, j) => j).filter((j) => j !== i)).slice(0, 3);
    const opts = shuffle([i, ...others]);
    $('quizStep').textContent = `${quiz.n + 1} / ${quiz.items.length}`;
    $('qLabel').textContent = type === 'w2d' ? 'What does this mean?' : 'Which word fits?';
    $('qPrompt').textContent = type === 'w2d' ? x.w : x.d;
    $('qPrompt').classList.toggle('serif', type === 'w2d');
    $('qOptions').innerHTML = opts.map((j) =>
      `<button class="opt" type="button" data-i="${j}">${esc(type === 'w2d' ? words[j].d : words[j].w)}</button>`
    ).join('');
    quiz.locked = false;
  }
  $('qOptions').addEventListener('click', (e) => {
    const b = e.target.closest('.opt');
    if (!b || quiz.locked) return;
    quiz.locked = true;
    const i = quiz.items[quiz.n], ok = +b.dataset.i === i;
    b.classList.add(ok ? 'right' : 'wrong');
    if (!ok) $('qOptions').querySelector(`[data-i="${i}"]`).classList.add('right');
    const c = ensure(i);
    c.heard = true;
    if (ok) quiz.score++;
    else { c.star = true; c.due = Math.min(c.due || today(), today()); quiz.missed.push(i); }
    save();
    buzz(ok ? 20 : [20, 40, 20]);
    setTimeout(() => {
      quiz.n++;
      if (quiz.n < quiz.items.length) return askQuestion();
      endQuiz();
    }, ok ? 700 : 1500);
  });
  function endQuiz() {
    $('quizQ').hidden = true;
    $('quizDone').hidden = false;
    $('quizStep').textContent = '';
    const s = quiz.score, n = quiz.items.length;
    $('quizScore').textContent = `${s} / ${n}`;
    $('quizMsg').textContent =
      s === n ? 'Perfect round!' :
      s >= n * 0.8 ? 'Great job. Missed words were starred for review.' :
      s >= n * 0.5 ? 'Good effort. The ones you missed are starred, so they show up in Cards and Starred review.' :
      'Tough round. Your missed words are starred; a quick review will lock them in.';
    logActivity('q', 1);
    updateCardsDot();
  }
  $('quizGo').addEventListener('click', startQuiz);
  $('quizAgain').addEventListener('click', startQuiz);

  // ================= Progress =================
  function renderProgress() {
    let known = 0, starred = 0;
    const cells = words.map((x, i) => {
      const m = mastery(i);
      if (m === 2) known++;
      if (isStarred(i)) starred++;
      return `<i class="m${m}" data-i="${i}" title="${esc(x.w)}"></i>`;
    });
    $('streakNum').textContent = streak();
    $('learnedNum').textContent = known;
    $('starNum').textContent = starred;
    $('learnedBar').style.width = ((known / words.length) * 100).toFixed(1) + '%';
    const w = walkLog();
    $('walkSub').textContent = `${fmtWalkTime(w.sec)} · ${w.heard.length} word${w.heard.length === 1 ? '' : 's'}${w.starred.length ? ` · ${w.starred.length} starred` : ''}`;
    $('wotdMiniWord').textContent = words[wotdIndex()].w;
    const cur = currentDay();
    $('days').innerHTML = chunks.map((c, k) =>
      `<li><button type="button" data-k="${k}" class="${S.done[k] ? 'done' : ''} ${k === cur ? 'cur' : ''}"><span class="n">${S.done[k] ? '✓' : k + 1}</span><span class="r">${esc(dayRange(k))}</span><span class="k">${c.b - c.a + 1}</span></button></li>`
    ).join('');
    $('grid').innerHTML = cells.join('');
  }
  $('days').addEventListener('click', (e) => {
    const b = e.target.closest('button[data-k]');
    if (!b) return;
    startDay(+b.dataset.k);
    showView('listen');
  });
  $('grid').addEventListener('click', (e) => {
    const c = e.target.closest('i[data-i]');
    if (!c) return;
    const i = +c.dataset.i;
    if (S.mode !== 'all') setMode('all');
    showView('listen');
    seekTo(words[i].s - 0.2);
    userPlay();
  });

  // ================= Shareable walk summary =================
  let shareScope = 'walk';
  const shareSheet = $('shareSheet');
  const shareCanvas = $('shareCanvas');

  function roundRect(ctx, x, y, w, h, r) {
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r);
    ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r);
    ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath();
  }

  function wrapText(ctx, text, x, y, maxW, lineH, maxLines) {
    const parts = String(text || '').split(/\s+/);
    let line = '', n = 0;
    for (let i = 0; i < parts.length; i++) {
      const test = line ? line + ' ' + parts[i] : parts[i];
      if (ctx.measureText(test).width > maxW && line) {
        n++;
        if (n >= maxLines) { ctx.fillText(line + '…', x, y); return y + lineH; }
        ctx.fillText(line, x, y);
        line = parts[i];
        y += lineH;
      } else {
        line = test;
      }
    }
    if (line) ctx.fillText(line, x, y);
    return y + lineH;
  }

  function formatDist(km, unit, approx) {
    const val = unit === 'mi' ? km * 0.621371 : km;
    return `${approx ? '~' : ''}${val.toFixed(1)} ${unit}`;
  }

  function renderShareCard() {
    if (!words.length) return;
    const W = 1080, H = 1350, PAD = 76;
    const ctx = shareCanvas.getContext('2d');
    const w = walkLog();
    const isWalk = shareScope === 'walk';

    // Gather metrics
    const totalKnown = words.reduce((a, _, i) => a + (mastery(i) === 2 ? 1 : 0), 0);
    const totalHeard = words.reduce((a, _, i) => a + (rec(i) && (rec(i).heard || rec(i).seen) ? 1 : 0), 0);
    const totalStarred = starredList().length;
    const totalSec = Object.values(S.days).reduce((a, d) => a + (d.l || 0), 0);
    const k = streak();

    const sec = isWalk ? w.sec : totalSec;
    const estKm = (sec / 3600) * 4.8;
    const hasCustom = isWalk && w.distKm !== null && !isNaN(w.distKm);
    const distLabel = hasCustom ? formatDist(w.distKm, w.unit, false) : formatDist(estKm, w.unit, sec > 0);
    const heroNum = isWalk ? w.heard.length : totalKnown;
    const heroLabel = isWalk
      ? `word${w.heard.length === 1 ? '' : 's'} learned on this walk`
      : `of ${words.length} GRE words mastered`;
    const starVal = isWalk ? w.starred.length : totalStarred;

    // Words to showcase
    let sampleIdxs = isWalk
      ? [...new Set([...w.starred, ...w.heard])]
      : words.map((_, i) => i).filter((i) => isStarred(i) || mastery(i) >= 1).slice(-20);
    if (!sampleIdxs.length) sampleIdxs = [wotdIndex()];
    const featuredIdx = (isWalk && w.starred.length ? w.starred[0] : sampleIdxs[0]);
    const feat = words[featuredIdx] || words[0];

    // Background
    ctx.fillStyle = '#0e0f12';
    ctx.fillRect(0, 0, W, H);
    const glow = ctx.createRadialGradient(W * 0.85, H * 0.12, 20, W * 0.85, H * 0.12, 620);
    glow.addColorStop(0, 'rgba(125, 211, 168, 0.12)');
    glow.addColorStop(1, 'rgba(125, 211, 168, 0)');
    ctx.fillStyle = glow;
    ctx.fillRect(0, 0, W, H);

    // Subtle frame
    roundRect(ctx, 32, 32, W - 64, H - 64, 40);
    ctx.strokeStyle = '#1f2127';
    ctx.lineWidth = 2;
    ctx.stroke();

    // Top metadata row
    const dateStr = new Date().toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }).toUpperCase();
    ctx.font = '600 24px -apple-system, BlinkMacSystemFont, "Inter", "Segoe UI", sans-serif';
    ctx.fillStyle = '#7c7f88';
    ctx.textBaseline = 'middle';
    ctx.fillText(`${dateStr}  ·  ${isWalk ? 'WALK SUMMARY' : 'GRE PROGRESS'}`, PAD, 112);

    if (k > 0) {
      const badge = `${k} DAY STREAK`;
      ctx.font = '700 22px -apple-system, BlinkMacSystemFont, "Inter", sans-serif';
      const bw = ctx.measureText(badge).width + 40;
      roundRect(ctx, W - PAD - bw, 88, bw, 48, 24);
      ctx.fillStyle = 'rgba(125, 211, 168, 0.16)';
      ctx.fill();
      ctx.strokeStyle = 'rgba(125, 211, 168, 0.45)';
      ctx.lineWidth = 1.5;
      ctx.stroke();
      ctx.fillStyle = '#7dd3a8';
      ctx.fillText(badge, W - PAD - bw + 20, 112);
    }

    // Hero number
    ctx.textBaseline = 'alphabetic';
    ctx.font = '700 152px Georgia, "New York", serif';
    ctx.fillStyle = '#f4f4f5';
    ctx.fillText(String(heroNum), PAD, 300);

    ctx.font = '500 36px -apple-system, BlinkMacSystemFont, "Inter", sans-serif';
    ctx.fillStyle = '#7dd3a8';
    ctx.fillText(heroLabel, PAD, 378);

    // 3-stat strip
    const gap = 22, cardY = 424, cardH = 152, cardW = (W - PAD * 2 - gap * 2) / 3;
    const stats = [
      { v: fmtWalkTime(sec), l: isWalk ? 'WALK TIME' : 'LISTEN TIME' },
      { v: distLabel, l: hasCustom ? 'DISTANCE' : 'EST. DISTANCE' },
      { v: `★ ${starVal}`, l: 'STARRED', green: true },
    ];
    stats.forEach((st, idx) => {
      const cx = PAD + idx * (cardW + gap);
      roundRect(ctx, cx, cardY, cardW, cardH, 26);
      ctx.fillStyle = '#16171b';
      ctx.fill();
      ctx.strokeStyle = '#1f2127';
      ctx.lineWidth = 2;
      ctx.stroke();

      ctx.font = '700 44px -apple-system, BlinkMacSystemFont, "Inter", sans-serif';
      ctx.fillStyle = st.green ? '#7dd3a8' : '#f4f4f5';
      ctx.fillText(st.v, cx + 28, cardY + 76);

      ctx.font = '600 20px -apple-system, BlinkMacSystemFont, "Inter", sans-serif';
      ctx.fillStyle = '#7c7f88';
      ctx.fillText(st.l, cx + 28, cardY + 120);
    });

    // Word chips section
    let y = 640;
    ctx.font = '600 22px -apple-system, BlinkMacSystemFont, "Inter", sans-serif';
    ctx.fillStyle = '#7c7f88';
    ctx.fillText(isWalk ? 'WORDS FROM THIS WALK' : 'RECENT WORDS', PAD, y);
    y += 28;

    let cx = PAD, rowCount = 0;
    const chipH = 54, chipGap = 14, maxRows = 3;
    let shown = 0;
    ctx.font = '600 26px -apple-system, BlinkMacSystemFont, "Inter", sans-serif';
    for (let idx = 0; idx < sampleIdxs.length; idx++) {
      const wi = sampleIdxs[idx];
      const star = isStarred(wi);
      const label = (star ? '★ ' : '') + words[wi].w;
      const cw = ctx.measureText(label).width + 40;
      if (cx + cw > W - PAD) {
        rowCount++;
        if (rowCount >= maxRows) break;
        cx = PAD;
        y += chipH + chipGap;
      }
      roundRect(ctx, cx, y, cw, chipH, 27);
      ctx.fillStyle = star ? 'rgba(125, 211, 168, 0.14)' : '#16171b';
      ctx.fill();
      ctx.strokeStyle = star ? '#7dd3a8' : '#262930';
      ctx.lineWidth = 1.5;
      ctx.stroke();
      ctx.fillStyle = star ? '#7dd3a8' : '#e4e4e7';
      ctx.textBaseline = 'middle';
      ctx.fillText(label, cx + 20, y + chipH / 2 + 1);
      cx += cw + chipGap;
      shown++;
    }
    const extra = sampleIdxs.length - shown;
    if (extra > 0) {
      const more = `+${extra} more`;
      const mw = ctx.measureText(more).width + 32;
      if (cx + mw <= W - PAD) {
        ctx.fillStyle = '#7c7f88';
        ctx.fillText(more, cx + 8, y + chipH / 2 + 1);
      }
    }

    // Featured word highlight box
    const boxY = 890, boxH = 210;
    roundRect(ctx, PAD, boxY, W - PAD * 2, boxH, 28);
    ctx.fillStyle = '#16171b';
    ctx.fill();
    ctx.strokeStyle = 'rgba(125, 211, 168, 0.3)';
    ctx.lineWidth = 2;
    ctx.stroke();

    ctx.textBaseline = 'alphabetic';
    ctx.font = '700 48px Georgia, "New York", serif';
    ctx.fillStyle = '#f4f4f5';
    ctx.fillText(feat.w, PAD + 34, boxY + 74);

    const wWidth = ctx.measureText(feat.w).width;
    if (feat.pos) {
      ctx.font = 'italic 26px -apple-system, BlinkMacSystemFont, "Inter", sans-serif';
      ctx.fillStyle = '#7dd3a8';
      ctx.fillText(feat.pos, PAD + 34 + wWidth + 18, boxY + 72);
    }
    ctx.font = '400 28px -apple-system, BlinkMacSystemFont, "Inter", sans-serif';
    ctx.fillStyle = '#c9cbd1';
    wrapText(ctx, feat.d, PAD + 34, boxY + 124, W - PAD * 2 - 68, 38, 2);

    // Overall progress bar
    const barY = 1152;
    ctx.font = '500 24px -apple-system, BlinkMacSystemFont, "Inter", sans-serif';
    ctx.fillStyle = '#7c7f88';
    ctx.fillText(`${totalHeard} heard · ${totalKnown} known of ${words.length}`, PAD, barY);
    const pct = Math.round((totalKnown / words.length) * 100);
    ctx.textAlign = 'right';
    ctx.fillStyle = '#7dd3a8';
    ctx.fillText(`${pct}%`, W - PAD, barY);
    ctx.textAlign = 'left';

    roundRect(ctx, PAD, barY + 18, W - PAD * 2, 12, 6);
    ctx.fillStyle = '#1f2127';
    ctx.fill();
    const fillW = Math.max(12, ((W - PAD * 2) * totalKnown) / words.length);
    roundRect(ctx, PAD, barY + 18, fillW, 12, 6);
    ctx.fillStyle = '#7dd3a8';
    ctx.fill();

    // Watermark footer: grew (GRE words)
    const footY = 1254;
    roundRect(ctx, PAD, footY - 30, 56, 56, 14);
    ctx.fillStyle = '#16171b';
    ctx.fill();
    ctx.strokeStyle = '#262930';
    ctx.lineWidth = 1.5;
    ctx.stroke();
    ctx.font = '700 28px Georgia, serif';
    ctx.fillStyle = '#f4f4f5';
    ctx.textAlign = 'center';
    ctx.fillText('Aa', PAD + 28, footY + 5);
    ctx.fillStyle = '#7dd3a8';
    ctx.fillRect(PAD + 14, footY + 13, 28, 3.5);
    ctx.textAlign = 'left';

    ctx.font = '700 38px Georgia, "New York", serif';
    ctx.fillStyle = '#f4f4f5';
    ctx.fillText('grew', PAD + 74, footY + 6);
    const gw = ctx.measureText('grew').width;
    ctx.font = '500 24px -apple-system, BlinkMacSystemFont, "Inter", sans-serif';
    ctx.fillStyle = '#7dd3a8';
    ctx.fillText('GRE words', PAD + 74 + gw + 14, footY + 4);

    ctx.textAlign = 'right';
    ctx.font = '500 22px -apple-system, BlinkMacSystemFont, "Inter", sans-serif';
    ctx.fillStyle = '#7c7f88';
    ctx.fillText('taiwrash.github.io/grew', W - PAD, footY + 4);
    ctx.textAlign = 'left';
  }

  function openShareSheet() {
    const w = walkLog();
    $('unitBtn').textContent = w.unit;
    const est = (w.sec / 3600) * 4.8 * (w.unit === 'mi' ? 0.621371 : 1);
    $('distInput').placeholder = `~${est.toFixed(1)} ${w.unit} (est.)`;
    $('distInput').value = w.distKm !== null ? (w.distKm * (w.unit === 'mi' ? 0.621371 : 1)).toFixed(1) : '';
    $('distRow').hidden = shareScope !== 'walk';
    renderShareCard();
    shareSheet.showModal();
  }

  $('openShareBtn').addEventListener('click', openShareSheet);
  $('walkMini').addEventListener('click', openShareSheet);

  shareSheet.querySelectorAll('.seg-btn').forEach((b) =>
    b.addEventListener('click', () => {
      shareScope = b.dataset.scope;
      shareSheet.querySelectorAll('.seg-btn').forEach((x) => x.classList.toggle('on', x === b));
      $('distRow').hidden = shareScope !== 'walk';
      renderShareCard();
    })
  );
  $('distInput').addEventListener('input', (e) => {
    const w = walkLog();
    const v = parseFloat(e.target.value);
    w.distKm = isNaN(v) || v < 0 ? null : (w.unit === 'mi' ? v / 0.621371 : v);
    save();
    renderShareCard();
  });
  $('unitBtn').addEventListener('click', () => {
    const w = walkLog();
    w.unit = w.unit === 'km' ? 'mi' : 'km';
    $('unitBtn').textContent = w.unit;
    const est = (w.sec / 3600) * 4.8 * (w.unit === 'mi' ? 0.621371 : 1);
    $('distInput').placeholder = `~${est.toFixed(1)} ${w.unit} (est.)`;
    if (w.distKm !== null) $('distInput').value = (w.distKm * (w.unit === 'mi' ? 0.621371 : 1)).toFixed(1);
    save();
    renderShareCard();
  });
  $('resetWalkBtn').addEventListener('click', () => {
    const unit = walkLog().unit;
    S.walk = { day: today(), sec: 0, heard: [], starred: [], distKm: null, unit };
    $('distInput').value = '';
    save();
    renderProgress();
    renderShareCard();
    toast('Walk counter reset');
  });

  function cardBlob() {
    return new Promise((res) => shareCanvas.toBlob((b) => res(b), 'image/png'));
  }
  async function downloadCard() {
    const blob = await cardBlob();
    if (!blob) return;
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `grew-walk-${new Date().toISOString().slice(0, 10)}.png`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
    toast('Summary image saved');
  }
  $('downloadCardBtn').addEventListener('click', downloadCard);
  $('shareCardBtn').addEventListener('click', async () => {
    const blob = await cardBlob();
    if (!blob) return;
    const file = new File([blob], `grew-walk-${new Date().toISOString().slice(0, 10)}.png`, { type: 'image/png' });
    if (navigator.canShare && navigator.canShare({ files: [file] })) {
      try {
        await navigator.share({ files: [file], title: 'grew — GRE walk summary', text: 'GRE vocab walk with grew' });
        return;
      } catch (err) {
        if (err && err.name === 'AbortError') return;
      }
    }
    downloadCard();
  });

  // ================= Word of the day =================
  function wotdIndex() {
    const d = today();
    if (S.wotdDay === d && words[S.wotdIdx]) return S.wotdIdx;
    const pool = words.map((_, i) => i).filter((i) => mastery(i) < 2);
    const list = pool.length ? pool : words.map((_, i) => i);
    S.wotdDay = d;
    S.wotdIdx = list[(d * 7919) % list.length];
    save();
    return S.wotdIdx;
  }
  function openWotd() {
    const i = wotdIndex(), x = words[i];
    const k = streak();
    $('wotdStreak').textContent = k ? `${k}-day streak, keep it going` : 'Start a streak today: listen for 3 minutes or review 5 cards';
    $('wotdWord').textContent = x.w;
    $('wotdPos').textContent = x.pos || '';
    $('wotdMeaning').textContent = x.d;
    $('wotdEx').textContent = x.ex ? `“${x.ex}”` : '';
    const day = currentDay();
    $('wotdStart').textContent = `Start Day ${day + 1}`;
    $('wotd').showModal();
  }
  $('wotdMini').addEventListener('click', openWotd);
  $('wotdHear').addEventListener('click', () => playClip(wotdIndex()));
  $('wotdStart').addEventListener('click', () => {
    $('wotd').close();
    startDay(currentDay());
    showView('listen');
  });

  // ================= Boot =================
  applySpeed(S.speed || 1);
  setupMediaSession();
  fetch('data.json')
    .then((r) => r.json())
    .then((data) => {
      segments = data.segments || [];
      words = (data.words || []).sort((a, b) => a.s - b.s);
      buildChunks();
      if (!chunks[S.dayIdx]) S.dayIdx = 0;
      renderLyrics();
      updateModeLabel();
      updateCardsDot();
      curWord = -2;
      sync(true);
      if (S.wotdShown !== today() && !new URLSearchParams(location.search).has('t')) {
        S.wotdShown = today();
        save();
        openWotd();
      }
    })
    .catch(() => { $('word').textContent = 'Could not load words'; });

  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});

  // ================= Install & offline audio =================
  let installEvt = null;
  const installBtn = $('installBtn');
  window.addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); installEvt = e; installBtn.hidden = false; });
  installBtn.addEventListener('click', async () => {
    if (!installEvt) return;
    installEvt.prompt();
    await installEvt.userChoice;
    installEvt = null;
    installBtn.hidden = true;
  });
  window.addEventListener('appinstalled', () => { installBtn.hidden = true; });

  const AUDIO_CACHE = 'gre-audio-v1';
  const audioUrl = new URL(audio.getAttribute('src'), location.href).href;
  const saveBtn = $('saveBtn');
  const savePct = $('savePct');
  const setSaved = () => {
    saveBtn.classList.remove('saving');
    saveBtn.classList.add('saved');
    savePct.textContent = '';
    saveBtn.setAttribute('aria-label', 'Saved for offline');
    saveBtn.title = 'Saved for offline';
  };
  if ('caches' in window) caches.open(AUDIO_CACHE).then((c) => c.match(audioUrl)).then((r) => { if (r) setSaved(); });
  else saveBtn.hidden = true;

  saveBtn.addEventListener('click', async () => {
    if (saveBtn.classList.contains('saved') || saveBtn.classList.contains('saving')) return;
    saveBtn.classList.add('saving');
    savePct.textContent = '0%';
    try {
      if (navigator.storage && navigator.storage.persist) navigator.storage.persist();
      const res = await fetch(audioUrl, { cache: 'no-store' });
      if (!res.ok || !res.body) throw new Error('download failed');
      const total = +res.headers.get('Content-Length') || 0;
      let loaded = 0;
      const progress = new TransformStream({
        transform(chunk, ctrl) {
          loaded += chunk.byteLength;
          if (total) savePct.textContent = Math.floor((loaded / total) * 100) + '%';
          ctrl.enqueue(chunk);
        },
      });
      const stored = new Response(res.body.pipeThrough(progress), { headers: { 'Content-Type': res.headers.get('Content-Type') || 'audio/mp4' } });
      await (await caches.open(AUDIO_CACHE)).put(audioUrl, stored);
      setSaved();
      toast('Saved for offline ✓');
    } catch (err) {
      saveBtn.classList.remove('saving');
      savePct.textContent = '';
      toast('Could not save. Check connection and storage.');
    }
  });
  // ================= Support / Donations =================
  let donateCfg = null;
  const safeUrl = (u) => { try { const p = new URL(String(u || '').trim()); return /^https?:$/.test(p.protocol) ? p.href : ''; } catch { return ''; } };

  function renderDonate(cfg) {
    $('donateMsg').textContent = (cfg && cfg.message) || 'grew is free and ad-free. Thank you for supporting it.';
    const intl = ((cfg && cfg.international) || []).filter((x) => safeUrl(x.url));
    const local = ((cfg && cfg.local) || []).filter((x) => safeUrl(x.url));
    const bank = cfg && cfg.bank && cfg.bank.accountNumber ? cfg.bank : null;

    const section = (title, items) => {
      if (!items.length) return '';
      return `<p class="donate-sec">${esc(title)}</p><div class="donate-group">${items.map((x) =>
        `<a class="donate-link" href="${esc(safeUrl(x.url))}" target="_blank" rel="noopener noreferrer"><div><b>${esc(x.label)}</b>${x.sub ? `<span>${esc(x.sub)}</span>` : ''}</div><span class="donate-arrow">↗</span></a>`
      ).join('')}</div>`;
    };

    let html = section('International', intl) + section('Local', local);
    if (bank) {
      html += `<p class="donate-sec">${local.length ? 'Direct bank transfer' : 'Local · Bank transfer'}</p>` +
        `<div class="bank-box"><div><p class="bank-num">${esc(bank.accountNumber)}</p>` +
        `<p class="bank-meta">${esc([bank.bank, bank.accountName].filter(Boolean).join(' · '))}</p></div>` +
        `<button class="copy-btn" type="button" data-copy="${esc(bank.accountNumber)}">Copy</button></div>`;
    }
    if (!html) {
      html = `<p class="donate-empty">Add your payment links or bank details in <code>donate.json</code> to show local and international donation options here.</p>`;
    }
    $('donateList').innerHTML = html;
  }

  $('donateList').addEventListener('click', (e) => {
    const b = e.target.closest('[data-copy]');
    if (!b) return;
    const val = b.dataset.copy;
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(val).then(() => toast('Account number copied')).catch(() => toast(val));
    } else {
      toast(val);
    }
  });

  $('supportBtn').addEventListener('click', async () => {
    if (!donateCfg) {
      try { donateCfg = await (await fetch('donate.json')).json(); } catch { donateCfg = {}; }
    }
    renderDonate(donateCfg);
    $('donateSheet').showModal();
  });

})();
