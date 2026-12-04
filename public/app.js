(() => {
  const $ = (id) => document.getElementById(id);
  const audio = $('audio');
  const lyrics = $('lyrics');
  const card = document.querySelector('.card');
  const SPEEDS = [1, 1.25, 1.5, 0.75];
  const POS_KEY = 'gre-pos';
  const SPEED_KEY = 'gre-speed';

  let segments = []; // [start, end, text]
  let words = [];    // { w, pos, d, s }
  let lineEls = [];
  let curLine = -1;
  let curWord = -2;
  let userScrollUntil = 0;
  let seeking = false;

  const fmt = (t) => {
    t = Math.max(0, Math.floor(t || 0));
    const h = Math.floor(t / 3600), m = Math.floor((t % 3600) / 60), s = t % 60;
    return (h ? h + ':' + String(m).padStart(2, '0') : m) + ':' + String(s).padStart(2, '0');
  };

  // Last index i where arr[i] start <= t
  const findIndex = (arr, t, key) => {
    let lo = 0, hi = arr.length - 1, ans = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (key(arr[mid]) <= t) { ans = mid; lo = mid + 1; } else hi = mid - 1;
    }
    return ans;
  };

  const escapeHtml = (s) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

  function render() {
    const vocab = words.map((x) => x.w.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
    const re = vocab.length ? new RegExp(`\\b(${vocab.join('|')})\\b`, 'gi') : null;
    const frag = document.createDocumentFragment();
    lineEls = segments.map(([s, , text], i) => {
      const p = document.createElement('p');
      p.className = 'line';
      p.dataset.i = i;
      const safe = escapeHtml(text);
      p.innerHTML = re ? safe.replace(re, '<mark>$1</mark>') : safe;
      frag.appendChild(p);
      return p;
    });
    lyrics.appendChild(frag);

    const list = $('list');
    list.innerHTML = words
      .map((x, i) => `<li><button type="button" data-i="${i}"><span class="w">${escapeHtml(x.w)}</span><span class="t">${fmt(x.s)}</span></button></li>`)
      .join('');
  }

  function showWord(i) {
    if (i === curWord) return;
    curWord = i;
    const x = words[i];
    $('word').textContent = x ? x.w : 'GRE Words';
    $('pos').textContent = x ? x.pos || '' : '';
    $('meaning').textContent = x ? x.d : 'Press play — each word and its meaning appears here as you listen.';
    $('count').textContent = words.length ? `${Math.max(i + 1, 0)} / ${words.length}` : '–';
    card.classList.remove('swap');
    void card.offsetWidth;
    card.classList.add('swap');
    updateMediaSession();
    document.querySelectorAll('.list .on').forEach((el) => el.classList.remove('on'));
    const li = document.querySelector(`.list button[data-i="${i}"]`);
    if (li) li.classList.add('on');
  }

  function showLine(i, force) {
    if (i === curLine && !force) return;
    if (lineEls[curLine]) lineEls[curLine].classList.remove('on');
    // mark everything before as past (cheap: only toggle around the change)
    const from = Math.min(i, curLine), to = Math.max(i, curLine);
    for (let k = Math.max(from, 0); k <= to && k < lineEls.length; k++) lineEls[k].classList.toggle('past', k < i);
    curLine = i;
    const el = lineEls[i];
    if (!el) return;
    el.classList.add('on');
    if (Date.now() > userScrollUntil && !document.hidden) {
      const top = el.offsetTop - lyrics.clientHeight * 0.38;
      lyrics.scrollTo({ top, behavior: force ? 'auto' : 'smooth' });
    }
  }

  function sync(force) {
    const t = audio.currentTime;
    if (!seeking && audio.duration) {
      $('seek').value = Math.round((t / audio.duration) * 1000);
      $('cur').textContent = fmt(t);
    }
    if (document.hidden && !force) {
      // keep lock-screen word in sync, skip DOM work
      showWord(findIndex(words, t + 0.2, (x) => x.s));
      return;
    }
    showLine(findIndex(segments, t + 0.15, (x) => x[0]), force);
    showWord(findIndex(words, t + 0.2, (x) => x.s));
  }

  let raf = 0;
  const loop = () => { sync(); raf = audio.paused ? 0 : requestAnimationFrame(loop); };

  // ---------- Media Session (lock screen / headphones / car) ----------
  function updateMediaSession() {
    if (!('mediaSession' in navigator)) return;
    const x = words[curWord];
    navigator.mediaSession.metadata = new MediaMetadata({
      title: x ? x.w : 'GRE Words',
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
    try {
      navigator.mediaSession.setPositionState({
        duration: audio.duration, playbackRate: audio.playbackRate, position: Math.min(audio.currentTime, audio.duration),
      });
    } catch (_) {}
  }

  function setupMediaSession() {
    if (!('mediaSession' in navigator)) return;
    const ms = navigator.mediaSession;
    const set = (a, fn) => { try { ms.setActionHandler(a, fn); } catch (_) {} };
    set('play', () => audio.play());
    set('pause', () => audio.pause());
    set('previoustrack', prevWord);
    set('nexttrack', nextWord);
    set('seekbackward', (e) => seekTo(audio.currentTime - (e.seekOffset || 10)));
    set('seekforward', (e) => seekTo(audio.currentTime + (e.seekOffset || 10)));
    set('seekto', (e) => seekTo(e.seekTime));
  }

  // ---------- Controls ----------
  function seekTo(t) {
    audio.currentTime = Math.max(0, Math.min(t, audio.duration || t));
    sync(true);
    updatePosition();
  }

  function prevWord() {
    const t = audio.currentTime;
    const i = findIndex(words, t + 0.2, (x) => x.s);
    // if just started this word, go to the previous one
    const target = i >= 0 && t - words[i].s > 2.5 ? i : i - 1;
    seekTo(target >= 0 ? words[target].s : 0);
  }

  function nextWord() {
    const i = findIndex(words, audio.currentTime + 0.2, (x) => x.s);
    if (words[i + 1]) seekTo(words[i + 1].s);
  }

  const toggle = () => (audio.paused ? audio.play() : audio.pause());

  $('playBtn').addEventListener('click', toggle);
  $('prevBtn').addEventListener('click', prevWord);
  $('nextBtn').addEventListener('click', nextWord);
  $('backBtn').addEventListener('click', () => seekTo(audio.currentTime - 10));

  $('speedBtn').addEventListener('click', () => {
    const next = SPEEDS[(SPEEDS.indexOf(audio.playbackRate) + 1) % SPEEDS.length];
    applySpeed(next);
    localStorage.setItem(SPEED_KEY, next);
  });
  function applySpeed(r) {
    audio.playbackRate = r;
    audio.defaultPlaybackRate = r;
    $('speedBtn').textContent = r + '×';
    updatePosition();
  }

  const seek = $('seek');
  seek.addEventListener('input', () => {
    seeking = true;
    $('cur').textContent = fmt((seek.value / 1000) * (audio.duration || 0));
  });
  seek.addEventListener('change', () => {
    seeking = false;
    seekTo((seek.value / 1000) * (audio.duration || 0));
  });

  lyrics.addEventListener('click', (e) => {
    const p = e.target.closest('.line');
    if (!p) return;
    userScrollUntil = 0;
    seekTo(segments[+p.dataset.i][0]);
    if (audio.paused) audio.play();
  });
  const pauseFollow = () => { userScrollUntil = Date.now() + 3500; };
  lyrics.addEventListener('wheel', pauseFollow, { passive: true });
  lyrics.addEventListener('touchmove', pauseFollow, { passive: true });

  // Word list
  const sheet = $('sheet');
  $('countBtn').addEventListener('click', () => {
    sheet.showModal();
    const on = sheet.querySelector('.on');
    if (on) on.scrollIntoView({ block: 'center' });
  });
  $('closeSheet').addEventListener('click', () => sheet.close());
  sheet.addEventListener('click', (e) => {
    if (e.target === sheet) return sheet.close();
    const b = e.target.closest('button[data-i]');
    if (!b) return;
    seekTo(words[+b.dataset.i].s);
    sheet.close();
    if (audio.paused) audio.play();
  });
  $('filter').addEventListener('input', (e) => {
    const q = e.target.value.trim().toLowerCase();
    sheet.querySelectorAll('.list li').forEach((li) => {
      li.hidden = q && !li.textContent.toLowerCase().includes(q);
    });
  });

  // Audio events
  audio.addEventListener('play', () => {
    document.body.classList.add('playing');
    $('playBtn').setAttribute('aria-label', 'Pause');
    if (!raf) raf = requestAnimationFrame(loop);
    if ('mediaSession' in navigator) navigator.mediaSession.playbackState = 'playing';
    updatePosition();
  });
  audio.addEventListener('pause', () => {
    document.body.classList.remove('playing');
    $('playBtn').setAttribute('aria-label', 'Play');
    if ('mediaSession' in navigator) navigator.mediaSession.playbackState = 'paused';
    localStorage.setItem(POS_KEY, audio.currentTime);
  });
  audio.addEventListener('timeupdate', () => { if (document.hidden) sync(); });
  audio.addEventListener('ratechange', updatePosition);
  audio.addEventListener('loadedmetadata', () => {
    $('dur').textContent = fmt(audio.duration);
    const saved = parseFloat(new URLSearchParams(location.search).get('t') || localStorage.getItem(POS_KEY));
    if (saved > 0 && saved < audio.duration - 5) audio.currentTime = saved;
    sync(true);
    updatePosition();
  });
  setInterval(() => { if (!audio.paused) localStorage.setItem(POS_KEY, audio.currentTime); }, 5000);

  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) { userScrollUntil = 0; sync(true); if (!audio.paused && !raf) raf = requestAnimationFrame(loop); }
  });

  document.addEventListener('keydown', (e) => {
    if (e.target.tagName === 'INPUT') return;
    if (e.code === 'Space') { e.preventDefault(); toggle(); }
    if (e.code === 'ArrowRight') nextWord();
    if (e.code === 'ArrowLeft') prevWord();
  });

  // Boot
  applySpeed(parseFloat(localStorage.getItem(SPEED_KEY)) || 1);
  setupMediaSession();
  fetch('data.json')
    .then((r) => r.json())
    .then((data) => {
      segments = data.segments || [];
      words = (data.words || []).sort((a, b) => a.s - b.s);
      render();
      curWord = -2;
      sync(true);
    })
    .catch(() => { $('word').textContent = 'Could not load transcript'; });

  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});

  // ---------- Install (Android / desktop Chrome; iOS uses Share → Add to Home Screen) ----------
  let installEvt = null;
  const installBtn = $('installBtn');
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    installEvt = e;
    installBtn.hidden = false;
  });
  installBtn.addEventListener('click', async () => {
    if (!installEvt) return;
    installEvt.prompt();
    await installEvt.userChoice;
    installEvt = null;
    installBtn.hidden = true;
  });
  window.addEventListener('appinstalled', () => { installBtn.hidden = true; });

  // ---------- Save audio for offline ----------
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

  if ('caches' in window) {
    caches.open(AUDIO_CACHE).then((c) => c.match(audioUrl)).then((r) => { if (r) setSaved(); });
  } else {
    saveBtn.hidden = true;
  }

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
      const stored = new Response(res.body.pipeThrough(progress), {
        headers: { 'Content-Type': res.headers.get('Content-Type') || 'audio/mp4' },
      });
      const cache = await caches.open(AUDIO_CACHE);
      await cache.put(audioUrl, stored);
      setSaved();
    } catch (err) {
      saveBtn.classList.remove('saving');
      savePct.textContent = '';
      alert('Could not save audio offline. Check your connection and free storage, then try again.');
    }
  });
})();
