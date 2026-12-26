/* tizenbrew-max-mod 1.0.0 - MIT. Plain ES2017, no build step.
 *
 * TizenBrew evaluates this file in every frame, very early (document.body may be null) and possibly more than once.
 * How it works: the Max TV app is a webpack/rspack bundle whose classes are all built by one tiny helper
 * (createClass(ctor, protoMembers, staticMembers)). The player lives in lazily loaded chunks, so we watch chunks arrive and,
 * only for the modules that contain the methods we need, hand the module a createClass that lets us wrap those methods.
 * Classes are recognised by their exact (unminified) method names, never by minified names, text or CSS classes.
 * If a class is not found, nothing is touched and the menu says so.
 */
(function () {
  'use strict';

  try { if (window.top !== window) return; } catch (e) { return; }
  if (!/(^|\.)(max|hbomax)\.com$/.test(location.hostname)) return;
  if (window.__maxMod) return;

  const VERSION = '1.0.0';
  const CHUNKS = 'webpackChunk_wbd_fuse_ctv_apps_max';
  const T0 = Date.now();
  const mod = { version: VERSION };
  Object.defineProperty(window, '__maxMod', { value: mod });

  // ---------------------------------------------------------------- small helpers
  const state = {
    hooks: { chunks: 'waiting', adBreaks: 'waiting', adState: 'waiting', player: 'waiting', pauseAds: 'waiting' },
    shims: [], drm: {}, mediaError: '', playerError: '', jsError: '', loadError: '', adsSkipped: 0, segmentsSkipped: 0,
    fallbackUsed: 0, booted: false, rateNote: ''
  };
  mod.state = state;

  function clean(x) { // never show query strings, tokens or ids on screen
    let s;
    try { s = typeof x === 'string' ? x : (x && (x.message || x.name)) || String(x); } catch (e) { s = 'unknown'; }
    return s.replace(/[?#][^\s)"']*/g, '').replace(/[A-Za-z0-9_-]{24,}/g, '..').slice(0, 150);
  }
  function guard(where, fn) {
    return function () {
      try { return fn.apply(this, arguments); } catch (e) { state.jsError = 'module/' + where + ': ' + clean(e); }
    };
  }

  // ---------------------------------------------------------------- settings
  const STORE = 'maxmod.settings.v1';
  const DEFAULTS = {
    skipAds: true, adFallback: 'fast', hidePauseAds: true,
    skipIntro: 'auto', skipRecap: 'auto', skipPromo: 'auto', skipCredits: 'app',
    toasts: true, speed: 1, speedStep: 0.25,
    clock: false, clock24: false, clockHidePlaying: true,
    dim: false, dimAfter: 60, dimLevel: 70, stats: false
  };
  const listeners = [];
  const cfg = Object.assign({}, DEFAULTS);
  try {
    const saved = JSON.parse(localStorage.getItem(STORE) || '{}');
    Object.keys(DEFAULTS).forEach(k => { if (saved && typeof saved[k] === typeof DEFAULTS[k]) cfg[k] = saved[k]; });
  } catch (e) { /* unreadable settings: use defaults */ }
  if (!(cfg.speed >= 0.5 && cfg.speed <= 2)) cfg.speed = 1;
  function setCfg(key, value) {
    cfg[key] = value;
    try { localStorage.setItem(STORE, JSON.stringify(cfg)); } catch (e) { toast('Settings could not be saved'); }
    listeners.forEach(fn => fn(key));
  }
  mod.settings = cfg;

  // ---------------------------------------------------------------- platform shims (real implementations always win)
  function noteShim(name) { if (state.shims.indexOf(name) < 0) state.shims.push(name); }
  const shimPlatform = guard('shims', function () {
    // The app builds its remote-control key map from getSupportedKeys() without a try/catch.
    const tz = window.tizen;
    if (tz) {
      let ok = false;
      try { ok = Array.isArray(tz.tvinputdevice.getSupportedKeys()); } catch (e) { /* shim below */ }
      if (!ok) {
        const keys = { MediaPlayPause: 10252, MediaPlay: 415, MediaPause: 19, MediaStop: 413, MediaRewind: 412, MediaFastForward: 417 };
        for (let i = 0; i < 10; i++) keys[i] = 48 + i;
        const list = Object.keys(keys).map(name => ({ name: name, code: keys[name] }));
        const real = tz.tvinputdevice || {};
        const dev = Object.create(real);
        const def = (n, v) => Object.defineProperty(dev, n, { value: v, configurable: true });
        def('getSupportedKeys', () => list);
        if (typeof real.registerKey !== 'function') def('registerKey', () => {});
        if (typeof real.registerKeyBatch !== 'function') def('registerKeyBatch', (k, done) => { if (done) done(); });
        try { Object.defineProperty(tz, 'tvinputdevice', { value: dev, configurable: true }); noteShim('tvinputdevice'); } catch (e) { noteShim('tvinputdevice FAILED'); }
      }
    }
    if (document.readyState === 'loading') return; // webapis.js may still be loading
    // getPlayerEngineConfigOverrideAsync() calls webapis.systeminfo.isSupportedVideoCodec("AV1") unguarded: if it throws, no video can start.
    let works = false;
    try { works = typeof window.webapis.systeminfo.isSupportedVideoCodec('AV1') === 'boolean'; } catch (e) { /* shim below */ }
    if (!works) {
      const av1 = () => {
        try { return MediaSource.isTypeSupported('video/mp4; codecs="av01.0.08M.08"'); } catch (e) { return false; }
      };
      try {
        if (!window.webapis) window.webapis = {};
        const info = Object.create(window.webapis.systeminfo || {});
        Object.defineProperty(info, 'isSupportedVideoCodec', { value: c => c === 'AV1' && av1(), configurable: true });
        Object.defineProperty(window.webapis, 'systeminfo', { value: info, configurable: true });
        noteShim('systeminfo.AV1');
      } catch (e) { noteShim('systeminfo.AV1 FAILED'); }
    }
  });
  shimPlatform();
  document.addEventListener('readystatechange', shimPlatform); // "interactive" fires before the app's deferred scripts run

  // ---------------------------------------------------------------- playback sessions
  // One session per player event bus. `ad` is only ever set from the app's own ad events.
  const sessions = new WeakMap();
  let current = null; // session whose player most recently loaded something
  mod.session = () => current;

  function sessionFor(bus) {
    let s = sessions.get(bus);
    if (!s) { s = { adapter: null }; resetSession(s); sessions.set(bus, s); }
    return s;
  }
  function resetSession(s) {
    endAd(s);
    s.live = false; s.streamMs = 0; s.contentMs = 0; s.pods = []; s.marks = []; s.done = {}; s.tries = {}; s.hint = false;
  }
  function videoOf(s) {
    try { return (s && s.adapter && s.adapter.getVideoElement()) || null; } catch (e) { return null; }
  }
  function podAt(s, ms) {
    return s.pods.filter(p => ms >= p.start - 500 && ms < p.end - 100)[0] || null;
  }

  // ---- ads
  function countAd(label) {
    state.adsSkipped++;
    if (cfg.toasts) toast(label || 'Ad break skipped');
  }
  function beginAd(s, pod) { // pod = {start,end} in stream ms, or null when the app does not say (live)
    if (s.ad && pod && s.ad.pod && s.ad.pod.start === pod.start) return;
    s.ad = { pod: pod, since: Date.now(), nextTry: 0 };
    // Deferred: we are inside the player's own range transition here.
    setTimeout(guard('ad', () => handleAd(s)), 0);
  }
  function adHint(s) { // these events can arrive early or late, so act only while the playhead is inside a known break
    s.hint = true;
    const pod = podAt(s, s.streamMs);
    if (pod) beginAd(s, pod);
  }
  function endAd(s) {
    s.hint = false;
    if (!s.ad) return;
    s.ad = null;
    stopFallback(s);
  }
  function handleAd(s) {
    if (!s.ad || !cfg.skipAds) return;
    const pod = s.ad.pod;
    const canSeek = !s.live && pod && pod.end > pod.start && s.adapter && typeof s.adapter._seekInternal === 'function';
    if (canSeek && Date.now() >= s.ad.nextTry) {
      const n = (s.tries[pod.start] || 0) + 1;
      if (n <= 2) {
        s.tries[pod.start] = n;
        s.ad.nextTry = Date.now() + 3000;
        // Same internal call the app's timeline manager uses for its own programmatic seeks.
        s.adapter._seekInternal(pod.end, pod.end);
        if (n === 1) countAd();
        return;
      }
    }
    if (!canSeek || Date.now() >= s.ad.nextTry) startFallback(s);
  }
  function startFallback(s) {
    if (s.fallback || cfg.adFallback === 'off') return;
    const v = videoOf(s);
    if (!v) return;
    s.fallback = { video: v, muted: v.muted, fast: cfg.adFallback === 'fast' && !s.live };
    state.fallbackUsed++;
    v.muted = true;
    applyRate(s);
    if (cfg.toasts) toast(s.fallback.fast ? 'Ad muted and sped up' : 'Ad muted');
  }
  listeners.push(key => { if (current && (key === 'skipAds' || key === 'adFallback')) stopFallback(current); });
  function stopFallback(s) {
    const f = s.fallback;
    if (!f) return;
    s.fallback = null;
    f.video.muted = f.muted;
    applyRate(s, true);
  }

  // ---- markers (intro / recap / promo / credits) from the app's playback info
  const KINDS = { intro: ['skipIntro', 'Intro'], recap: ['skipRecap', 'Recap'], 're-cap': ['skipRecap', 'Recap'], promo: ['skipPromo', 'Promo'], credits: ['skipCredits', 'Credits'] };
  function readMarks(playable) {
    const infos = (playable && playable.streamInfos) || [];
    const marks = [];
    for (let i = 0; i < infos.length && !marks.length; i++) {
      (infos[i].videoPeriods || []).forEach(p => {
        if (p.type !== 'main') return;
        (p.annotations || []).forEach(a => {
          const kind = a.type === 'skip' && KINDS[a.secondaryType];
          if (kind && a.endMs - a.startMs > 2000) marks.push({ cfg: kind[0], name: kind[1], start: a.startMs, end: a.endMs });
        });
      });
    }
    return marks;
  }
  function checkMarks(s) {
    if (s.ad || s.live || !s.adapter) return;
    const v = videoOf(s);
    if (!v || v.paused || v.seeking) return;
    for (let i = 0; i < s.marks.length; i++) {
      const m = s.marks[i];
      if (s.done[i] || cfg[m.cfg] !== 'auto' || s.contentMs < m.start || s.contentMs > m.end - 1500) continue;
      s.done[i] = true; // once per playback, so rewinding into an intro lets you watch it
      s.adapter.seek(m.end); // what the app's own "Skip Intro" button calls (content ms)
      state.segmentsSkipped++;
      if (cfg.toasts) toast(m.name + ' skipped');
      return;
    }
  }

  const onProgress = guard('progress', function (s, streamMs, contentMs) {
    s.streamMs = streamMs; s.contentMs = contentMs;
    if (s.hint && !s.ad) { const pod = podAt(s, streamMs); if (pod) beginAd(s, pod); }
    if (s.ad) {
      const p = s.ad.pod;
      if (p && !s.live && (streamMs < p.start - 1000 || streamMs >= p.end)) endAd(s);
      else handleAd(s);
    }
    checkMarks(s);
    if (!s.rateChecked) { s.rateChecked = true; applyRate(s); }
  });

  // ---------------------------------------------------------------- playback speed
  const watched = new WeakSet(); // videos whose rate we have changed at least once
  const attached = new WeakSet();
  function wantedRate(s) {
    if (s.fallback) return s.fallback.fast ? 2 : 1;
    const v = videoOf(s);
    if (!v || s.live || !(v.duration >= 180)) return 1; // live streams and short previews stay at normal speed
    return cfg.speed;
  }
  function applyRate(s, force) {
    const v = videoOf(s);
    if (!v) return;
    if (!attached.has(v)) {
      attached.add(v);
      const again = guard('rate', () => { if (videoOf(current) === v) applyRate(current); });
      let resets = 0, since = 0;
      v.addEventListener('ratechange', guard('rate', () => {
        if (!watched.has(v) || videoOf(current) !== v || v.playbackRate === wantedRate(current)) return;
        if (Date.now() - since > 10000) { since = Date.now(); resets = 0; }
        if (++resets > 8) { state.rateNote = 'TV keeps resetting speed'; return; }
        setTimeout(again, 50);
      }));
      ['loadedmetadata', 'playing', 'durationchange'].forEach(e => v.addEventListener(e, again));
      v.addEventListener('error', () => { state.mediaError = v.error ? 'code ' + v.error.code + ' ' + clean(v.error.message || '') : ''; });
    }
    const want = wantedRate(s);
    if (want === 1 && !watched.has(v) && !force) return; // never touch a video at default settings
    if (v.playbackRate === want) return;
    watched.add(v);
    try { v.playbackRate = want; state.rateNote = ''; } catch (e) { state.rateNote = 'speed refused: ' + clean(e); }
  }
  function setSpeed(x) {
    x = Math.min(2, Math.max(0.5, Math.round(x * 100) / 100));
    setCfg('speed', x);
    if (current) applyRate(current, true);
    toast('Speed ' + x + 'x' + (current && current.live && x !== 1 ? ' (not used on live streams)' : ''));
  }

  // ---------------------------------------------------------------- hooks into the app's classes
  function wrap(proto, name, make) {
    const orig = proto[name];
    if (typeof orig !== 'function') throw new Error('missing ' + name);
    const w = make(orig);
    Object.defineProperty(proto, name, { value: w, configurable: true, writable: true, enumerable: false });
  }
  function after(proto, name, fn) { // run fn after the original; the original's result and exceptions are untouched
    const safe = guard(name, fn);
    wrap(proto, name, orig => function () {
      const r = orig.apply(this, arguments);
      safe.call(this, arguments, r);
      return r;
    });
  }

  const TARGETS = [
    { // The player's record of which ad breaks were already watched. The player itself jumps over watched breaks and allows
      // seeking past them, so answering "watched" makes it skip with its own code. VOD only.
      hook: 'adBreaks', marker: 'isAdBreakOrSlotViewed', keys: ['isAdBreakOrSlotViewed', 'markAdBreakAsViewed', 'markAdBreakSlotAsForgiven'],
      patch(p) {
        wrap(p, 'isAdBreakOrSlotViewed', orig => function (brk) {
          try { if (cfg.skipAds && brk && brk.parent && brk.parent.isManifestTypeDynamic === false) return true; } catch (e) { /* fall through */ }
          return orig.apply(this, arguments);
        });
      }
    },
    { // The class that turns "already watched" into a seek: used only to count and announce skips.
      hook: null, marker: 'isAdBreakOrSlotViewed', keys: ['onActiveRangeEntered', '_handleChapterOrPromoRangeEnded', '_mediateSeekForStaticManifest'],
      patch(p) {
        const note = (args, r) => { if (r && r.reason === 'SKIP_VIEWED_AD_BREAK' && r !== args[1] && cfg.skipAds) countAd(); };
        after(p, 'onActiveRangeEntered', note);
        after(p, '_handleChapterOrPromoRangeEnded', note);
      }
    },
    { // Player event bus: the app's own ad, timeline and progress events.
      hook: 'adState', marker: 'publishAdRollStart', keys: ['publishAdRollStart', 'publishAdRollEnd', 'publishTimelineUpdate', 'publishPlaybackProgress', 'publishActiveRangeChange', 'publishLegacyActiveRangeChange'],
      patch(p) {
        after(p, 'publishPlaybackSessionInitiatedEvent', function () { resetSession(sessionFor(this)); });
        after(p, 'publishPlaybackSessionInvalidatedEvent', function () { resetSession(sessionFor(this)); });
        after(p, 'publishPlaybackInfoResolutionEndEvent', function (a) { const s = sessionFor(this); s.marks = readMarks(a[0]); s.done = {}; });
        after(p, 'publishTimelineUpdate', function (a) {
          const s = sessionFor(this);
          s.live = a[3] === true;
          s.pods = ((a[0] && a[0].children) || []).filter(c => c.type === 'AdPod' && c.endTime > c.startTime).map(c => ({ start: c.startTime, end: c.endTime }));
        });
        after(p, 'publishPlaybackProgress', function (a) { onProgress(sessionFor(this), a[0], a[1]); });
        // Newer timeline manager: typed ranges.
        after(p, 'publishActiveRangeChange', function (a) {
          const s = sessionFor(this), r = a[0] && a[0].range;
          if (!r) return;
          // A break holding any PROMO item is typed PROMO_BREAK by the app and is not covered by the adBreaks hook.
          if (r.rangeType !== 'LINEAR_AD' && r.rangeType !== 'TARGETED_PROMO') return endAd(s);
          beginAd(s, r.parent && r.parent.endTimeMs > r.parent.startTimeMs ? { start: r.parent.startTimeMs, end: r.parent.endTimeMs } : null);
        });
        // Older ad plugin: AdPod / ContentChapter ranges.
        after(p, 'publishLegacyActiveRangeChange', function (a) {
          const s = sessionFor(this), r = a[1];
          if (!r) return;
          if (r.type === 'ContentChapter') return endAd(s);
          if (r.type !== 'AdPod') return;
          if (s.live) return beginAd(s, null);
          adHint(s);
        });
        after(p, 'publishAdRollStart', function () {
          const s = sessionFor(this);
          if (s.live) return beginAd(s, null);
          adHint(s);
        });
        after(p, 'publishAdRollEnd', function () { const s = sessionFor(this); if (s.live || !podAt(s, s.streamMs)) endAd(s); });
        ['publishPlayerError', 'publishRecoverablePlayerError'].forEach((n, i) => after(p, n, function (a) {
          state.playerError = (i ? 'recovered ' : '') + clean(String(a[0])) + ' ' + clean(a[1] || '');
        }));
      }
    },
    { // The object between the player API and the media engine: gives us the video element and the app's own seek.
      hook: 'player', marker: '_resolveRelativePositionToContentPositionMs', keys: ['getVideoElement', '_observeCurrentTime', '_resolveRelativePositionToContentPositionMs', 'load', 'seek'],
      patch(p) {
        const own = guard('load', function (a) { const s = sessionFor(a._eventBus); s.adapter = a; s.rateChecked = false; current = s; });
        wrap(p, 'load', orig => function () { own(this); return orig.apply(this, arguments); });
        wrap(p, 'destroy', orig => function () {
          guard('destroy', a => { const s = sessionFor(a._eventBus); resetSession(s); s.adapter = null; if (current === s) current = null; })(this);
          return orig.apply(this, arguments);
        });
      }
    },
    { // Still-image ads shown while paused: stop the timer that would request one.
      hook: 'pauseAds', marker: '_startDelayTimer', keys: ['_startDelayTimer', '_cancelDelayTimer', '_emitHiddenState'],
      patch(p) {
        wrap(p, '_startDelayTimer', orig => function () { if (!cfg.hidePauseAds) return orig.apply(this, arguments); });
      }
    }
  ];
  const MARKERS = TARGETS.map(t => t.marker).filter((m, i, all) => all.indexOf(m) === i);

  const inspectClass = guard('class', function (ctor, members) {
    if (!Array.isArray(members) || members.length < 3) return;
    const names = {};
    members.forEach(m => { names[m.key] = true; });
    TARGETS.forEach(t => {
      if (!t.keys.every(k => names[k])) return;
      try { t.patch(ctor.prototype); if (t.hook) state.hooks[t.hook] = 'ok'; } catch (e) {
        if (t.hook) state.hooks[t.hook] = 'failed';
        state.jsError = 'module/hook: ' + clean(e);
      }
    });
  });

  const fnText = Function.prototype.toString;
  function isClassHelper(m) {
    return !!m && typeof m._ === 'function' && m._.length === 3 && /\(\w+\.prototype,\s*\w+\)/.test(fnText.call(m._));
  }
  function wrapFactory(factory, markers) {
    const wrapped = function (module, exports, req) {
      let helper = null;
      const req2 = function (id) {
        const m = req(id);
        if (helper && helper.real === m) return helper.fake;
        if (!isClassHelper(m)) return m;
        const make = m._;
        const fake = Object.create(m, { _: { value: function (ctor, members) { const r = make.apply(this, arguments); inspectClass(ctor, members); return r; } } });
        helper = { real: m, fake: fake };
        return fake;
      };
      Object.setPrototypeOf(req2, req); // req.d, req.e, req.n ... keep working
      const r = factory.call(this, module, exports, req2);
      TARGETS.forEach(t => { if (t.hook && markers.indexOf(t.marker) >= 0 && state.hooks[t.hook] === 'waiting') state.hooks[t.hook] = 'missing'; });
      return r;
    };
    return wrapped;
  }
  const scanModules = guard('scan', function (modules) {
    Object.keys(modules || {}).forEach(id => {
      const f = modules[id];
      if (typeof f !== 'function') return;
      const src = fnText.call(f);
      const found = MARKERS.filter(m => src.indexOf(m) >= 0);
      if (found.length) modules[id] = wrapFactory(f, found);
    });
  });
  guard('chunks', function () {
    const list = window[CHUNKS] = window[CHUNKS] || [];
    let push = list.push; // already the runtime's push if we are late
    const late = push !== Array.prototype.push;
    list.forEach(c => { if (!late) scanModules(c[1]); });
    let active = null;
    const hooked = function (chunk) {
      // The runtime keeps whatever push it finds (us) as its parent and calls it back with the same chunk: just store it then.
      if (!chunk || chunk === active) return Array.prototype.push.apply(list, arguments);
      const outer = active;
      active = chunk;
      try { scanModules(chunk[1]); state.hooks.chunks = 'ok'; return push.apply(list, arguments); } finally { active = outer; }
    };
    Object.defineProperty(list, 'push', { configurable: true, get: () => hooked, set: v => { push = v; } });
    if (late) list.push([['maxmod'], {}, req => scanModules(req.m)]); // modules registered before us but maybe not run yet
  })();

  // ---------------------------------------------------------------- diagnostics data
  window.addEventListener('error', e => {
    const t = e.target;
    if (t && t !== window && (t.tagName === 'SCRIPT' || t.tagName === 'LINK')) {
      const src = String(t.src || t.href || '');
      if (src.indexOf('$WEBAPIS') < 0) state.loadError = 'could not load ' + src.replace(/[?#].*/, '').split('/').pop().slice(0, 60);
    } else if (e.message) state.jsError = clean(e.message);
  }, true);
  window.addEventListener('unhandledrejection', e => { state.jsError = 'promise: ' + clean(e.reason); });

  function probeDrm() {
    if (state.drmStarted) return;
    state.drmStarted = true;
    const conf = [{ initDataTypes: ['cenc'], videoCapabilities: [{ contentType: 'video/mp4; codecs="avc1.640028"' }], audioCapabilities: [{ contentType: 'audio/mp4; codecs="mp4a.40.2"' }] }];
    [['PlayReady', 'com.microsoft.playready'], ['Widevine', 'com.widevine.alpha']].forEach(([name, id]) => {
      if (!navigator.requestMediaKeySystemAccess) { state.drm[name] = 'no EME'; return; }
      state.drm[name] = '...';
      navigator.requestMediaKeySystemAccess(id, conf).then(() => { state.drm[name] = 'yes'; }, e => { state.drm[name] = 'no (' + clean(e.name || e) + ')'; });
    });
  }
  function booted() {
    // The app's router sets a "#/..." route with its first screen. (A hidden splash proves nothing: a stuck app hides it too.)
    return location.hash.length > 1 && !!document.querySelector('canvas');
  }

  // ---------------------------------------------------------------- UI
  const CSS = '#mm-root{position:fixed;left:0;top:0;width:100%;height:100%;z-index:2147483647;pointer-events:none;font:2.6vh/1.35 sans-serif;color:#fff}'
    + '#mm-root>div{position:absolute;box-sizing:border-box;display:none}#mm-root>div.on{display:block}'
    + '#mm-dim{left:0;top:0;width:100%;height:100%;background:#000}'
    + '#mm-menu{right:4vh;top:6vh;width:72vh;max-height:88vh;padding:3vh;background:#14101fF5;border:.2vh solid #5b4a8a;border-radius:2vh}'
    + '#mm-menu h1{font-size:3.4vh;margin:0 0 .4vh;font-weight:700}#mm-menu .sub{color:#b9b0d6;font-size:2.1vh;margin-bottom:1.6vh}'
    + '#mm-menu .row{display:flex;justify-content:space-between;padding:1.05vh 1.6vh;border-radius:1vh}#mm-menu .row.sel{background:#7c4dff}'
    + '#mm-menu .val{color:#d9ceff;margin-left:3vh;text-align:right}#mm-menu .sel .val{color:#fff}#mm-menu .hint{color:#b9b0d6;font-size:2.1vh;margin-top:1.4vh;min-height:5.7vh}'
    + '#mm-diag{left:4vh;top:4vh;width:96vh;padding:2.4vh 3vh;background:#000000F0;border:.2vh solid #888;border-radius:1.6vh;font-size:2.7vh}'
    + '#mm-diag b{display:inline-block;width:23vh;color:#9fd0ff;font-weight:400;vertical-align:top}#mm-diag span{display:inline-block;width:65vh;word-wrap:break-word}#mm-diag .bad{color:#ff9d8a}#mm-diag .good{color:#9df0a8}'
    + '#mm-toast{left:50%;bottom:12vh;transform:translateX(-50%);padding:1.6vh 3.4vh;background:#14101fF0;border-radius:4vh;font-size:3vh;white-space:nowrap}'
    + '#mm-clock{right:4vh;top:3vh;font-size:3.2vh;text-shadow:0 0 .8vh #000}#mm-stats{left:3vh;bottom:3vh;padding:1.2vh 2vh;background:#000000B0;border-radius:1vh;font-size:2.2vh;white-space:pre}';
  const ui = {};
  function el(tag, cls, text) { const e = document.createElement(tag); if (cls) e.className = cls; if (text !== undefined) e.textContent = text; return e; }
  function ensureUi() {
    if (ui.root && ui.root.isConnected) return true;
    if (!document.body) return false;
    if (!ui.root) {
      ui.root = el('div'); ui.root.id = 'mm-root';
      const style = el('style', '', CSS); ui.root.appendChild(style);
      ['dim', 'clock', 'stats', 'diag', 'toast', 'menu'].forEach(n => { ui[n] = el('div'); ui[n].id = 'mm-' + n; ui.root.appendChild(ui[n]); });
    }
    document.body.appendChild(ui.root);
    return true;
  }
  function show(name, on) { if (ensureUi()) ui[name].className = on ? 'on' : ''; }
  let toastTimer = 0;
  function toast(text) {
    if (!ensureUi()) return;
    ui.toast.textContent = text;
    show('toast', true);
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => show('toast', false), 2600);
  }

  // ---- diagnostics panel
  let diagOpen = false, diagAuto = false;
  function diagLines() {
    const h = state.hooks, v = videoOf(current), sh = state.shims, d = state.drm;
    const ok = Object.keys(h).filter(k => h[k] === 'ok'), bad = Object.keys(h).filter(k => h[k] === 'missing' || h[k] === 'failed'), wait = Object.keys(h).filter(k => h[k] === 'waiting');
    let video = 'none yet';
    if (v) {
      const q = v.getVideoPlaybackQuality ? v.getVideoPlaybackQuality() : {};
      video = (v.paused ? 'paused' : 'playing') + ' ready=' + v.readyState + ' ' + v.videoWidth + 'x' + v.videoHeight + ' ' + v.playbackRate + 'x'
        + (v.muted ? ' muted' : '') + ' dropped ' + (q.droppedVideoFrames || 0) + (current.live ? ' live' : '') + (current.ad ? ' IN AD' : '');
    }
    const up = Math.round((Date.now() - T0) / 1000);
    const api = !window.tizen ? 'tizen missing' : !window.webapis ? 'webapis missing' : 'tizen + webapis';
    return [
      ['Max mod', VERSION + '  (up ' + up + ' s)'],
      ['App start', state.booted ? 'OK' : (up < 20 ? 'starting...' : 'NOT STARTED: ' + bootReason()), state.booted ? 'good' : 'bad'],
      ['Hooks found', ok.join(', ') || 'none', ok.length ? 'good' : ''],
      ['Hooks missing', bad.join(', ') || 'none', bad.length ? 'bad' : 'good'],
      ['Hooks waiting', wait.length ? wait.join(', ') + ' (load with first video)' : 'none'],
      ['Shims / API', (sh.join(', ') || 'none') + ' / ' + api],
      ['DRM', 'PlayReady ' + (d.PlayReady || '?') + ', Widevine ' + (d.Widevine || '?')],
      ['Video', video],
      ['Media error', state.mediaError || 'none', state.mediaError ? 'bad' : ''],
      ['Player error', state.playerError || 'none', state.playerError ? 'bad' : ''],
      ['JS error', state.jsError || 'none', state.jsError ? 'bad' : ''],
      ['Skipped', 'ads ' + state.adsSkipped + ', intros etc. ' + state.segmentsSkipped + ', ads muted ' + state.fallbackUsed],
      ['Speed', cfg.speed + 'x' + (state.rateNote ? ' - ' + state.rateNote : ''), state.rateNote ? 'bad' : '']
    ];
  }
  function bootReason() {
    if (state.loadError) return state.loadError;
    if (navigator.onLine === false) return 'TV is offline';
    if (state.jsError) return state.jsError;
    if (state.hooks.chunks !== 'ok') return 'app scripts did not run';
    return 'scripts ran but no screen appeared';
  }
  const drawDiag = guard('diag', function () {
    if (!diagOpen || !ensureUi()) return;
    ui.diag.textContent = '';
    diagLines().forEach(([k, v, cls]) => { const r = el('div'); r.appendChild(el('b', '', k)); r.appendChild(el('span', cls || '', v)); ui.diag.appendChild(r); });
    ui.diag.appendChild(el('div', '', 'Close: ChannelDown or Blue'));
  });
  function setDiag(on, auto) { diagOpen = on; diagAuto = !!auto; if (on) probeDrm(); show('diag', on); drawDiag(); }

  // ---- menu
  const SKIP = [['auto', 'Auto skip'], ['app', "Ask (app's button)"]];
  const onOff = [[true, 'On'], [false, 'Off']];
  const pick = (key, label, options, hint) => ({ label: label, hint: hint, value: () => (options.filter(o => o[0] === cfg[key])[0] || ['', String(cfg[key])])[1],
    move: d => { let i = options.map(o => o[0]).indexOf(cfg[key]); i = (i + d + options.length) % options.length; setCfg(key, options[i][0]); } });
  const sub = (label, page) => ({ label: label, value: () => '›', enter: () => openPage(page) });
  function adStatus() {
    const h = state.hooks;
    if ([h.adBreaks, h.adState, h.player].every(x => x === 'waiting')) return 'Ready. Connects when the first video loads.';
    if (h.adBreaks === 'ok' && h.adState === 'ok' && h.player === 'ok') return 'Connected to the player.';
    if (h.adState === 'ok' && h.player === 'ok') return 'Partly connected: breaks are skipped just after they start.';
    return 'NOT connected: this app version changed, so ads are left alone.';
  }
  const PAGES = {
    main: { title: 'HBO Max mod', sub: () => 'v' + VERSION + ' · ' + adStatus(), items: () => [
      { label: 'Playback speed', value: () => cfg.speed + 'x', hint: 'Left / Right to change, OK for normal speed. Not used on live streams or short previews.', move: d => setSpeed(cfg.speed + d * cfg.speedStep), enter: () => setSpeed(1) },
      sub('Ads', 'ads'), sub('Skip intros and recaps', 'segments'), sub('Screen', 'screen'),
      pick('toasts', 'Messages when skipping', onOff),
      pick('speedStep', 'Speed step', [[0.05, '0.05'], [0.1, '0.1'], [0.25, '0.25'], [0.5, '0.5']]),
      { label: 'Diagnostics', value: () => (diagOpen ? 'Shown' : 'Hidden'), hint: 'Take a photo of this panel if something does not work.', enter: () => setDiag(!diagOpen), move: () => setDiag(!diagOpen) },
      { label: 'Reset all settings', value: () => '', enter: () => { Object.keys(DEFAULTS).forEach(k => setCfg(k, DEFAULTS[k])); if (current) applyRate(current, true); toast('Settings reset'); } }
    ] },
    ads: { title: 'Ads', sub: adStatus, items: () => [
      pick('skipAds', 'Skip ad breaks', onOff, 'Movies and episodes. Live channels cannot be skipped, only muted.'),
      pick('adFallback', 'If a break cannot be skipped', [['fast', 'Mute + 2x'], ['mute', 'Mute'], ['off', 'Do nothing']], 'Only while the app itself reports an ad. Live ads are muted, never sped up.')
    ].concat(state.hooks.pauseAds === 'missing' || state.hooks.pauseAds === 'failed' ? [] : [pick('hidePauseAds', 'Hide ads on the pause screen', onOff)]) },
    segments: { title: 'Skip intros and recaps', sub: () => "Uses the app's own markers. Each is skipped once, so you can rewind.", items: () => [
      pick('skipIntro', 'Intro', SKIP), pick('skipRecap', 'Recap', SKIP), pick('skipPromo', 'Promo', SKIP),
      pick('skipCredits', 'Credits', SKIP, 'Only titles where the app offers to skip credits.')] },
    screen: { title: 'Screen', sub: () => '', items: () => [
      pick('clock', 'Clock', onOff), pick('clock24', 'Clock format', [[false, '12 hour'], [true, '24 hour']]), pick('clockHidePlaying', 'Hide clock while playing', onOff),
      pick('dim', 'Dim when paused', onOff), pick('dimAfter', 'Dim after', [[30, '30 s'], [60, '1 min'], [120, '2 min'], [300, '5 min']]), pick('dimLevel', 'Dim amount', [[50, '50%'], [70, '70%'], [85, '85%']]),
      pick('stats', 'Playback stats', onOff)] }
  };
  let page = null, sel = 0;
  const trail = [];
  function openPage(name) { if (page) trail.push([page, sel]); page = name; sel = 0; drawMenu(); }
  function closeMenu() { page = null; trail.length = 0; show('menu', false); }
  function menuBack() { if (trail.length) { const t = trail.pop(); page = t[0]; sel = t[1]; drawMenu(); } else closeMenu(); }
  const drawMenu = guard('menu', function () {
    if (!page || !ensureUi()) return;
    const p = PAGES[page], items = p.items();
    sel = Math.min(sel, items.length - 1);
    ui.menu.textContent = '';
    ui.menu.appendChild(el('h1', '', p.title));
    ui.menu.appendChild(el('div', 'sub', p.sub()));
    items.forEach((it, i) => { const r = el('div', 'row' + (i === sel ? ' sel' : '')); r.appendChild(el('div', '', it.label)); r.appendChild(el('div', 'val', it.value())); ui.menu.appendChild(r); });
    ui.menu.appendChild(el('div', 'hint', items[sel].hint || 'Arrows to move and change, OK to select, Back to return.'));
    show('menu', true);
  });
  mod.page = () => page;

  // ---- remote control. Capture phase on window, so this runs before the app's own (bubbling) handlers.
  const KEY = { LEFT: 37, UP: 38, RIGHT: 39, DOWN: 40, ENTER: 13, BACK: 10009, ESC: 27, CH_UP: 427, CH_DOWN: 428, GREEN: 404, BLUE: 406 };
  const swallowed = {};
  function onKey(code) { // true = handled, hide from the app
    if (code === KEY.CH_UP || code === KEY.GREEN) { if (page) closeMenu(); else openPage('main'); return true; }
    if (code === KEY.CH_DOWN || code === KEY.BLUE) { setDiag(!diagOpen); if (page) drawMenu(); return true; }
    if (!page) return false;
    const items = PAGES[page].items(), it = items[sel];
    switch (code) {
      case KEY.UP: sel = (sel + items.length - 1) % items.length; break;
      case KEY.DOWN: sel = (sel + 1) % items.length; break;
      case KEY.LEFT: if (it.move) it.move(-1); break;
      case KEY.RIGHT: if (it.move) it.move(1); else if (it.enter && it.value() === '›') { it.enter(); return true; } break;
      case KEY.ENTER: if (it.enter) it.enter(); else it.move(1); break;
      case KEY.BACK: case KEY.ESC: menuBack(); return true;
      default: return false;
    }
    drawMenu();
    return true;
  }
  const safeKey = guard('key', onKey);
  let lastKey = Date.now();
  window.addEventListener('keydown', e => {
    lastKey = Date.now();
    const code = e.keyCode || e.which;
    if (safeKey(code)) { swallowed[code] = true; e.preventDefault(); e.stopImmediatePropagation(); } else swallowed[code] = false;
  }, true);
  window.addEventListener('keyup', e => {
    const code = e.keyCode || e.which;
    if (swallowed[code]) { swallowed[code] = false; e.preventDefault(); e.stopImmediatePropagation(); }
  }, true);
  // TizenBrew registers these before opening the page; repeat in case registration does not survive the navigation.
  ['ChannelUp', 'ChannelDown', 'ColorF1Green', 'ColorF3Blue'].forEach(k => { try { window.tizen.tvinputdevice.registerKey(k); } catch (e) { /* already registered or not on this remote */ } });

  // ---- one slow ticker for everything that needs time
  let pausedSince = 0;
  const tick = guard('tick', function () {
    if (!state.booted && booted()) { state.booted = true; if (diagAuto) setDiag(false); }
    if (!state.booted && !diagOpen && !state.warned && Date.now() - T0 > 20000) { state.warned = true; setDiag(true, true); }
    if (diagOpen) drawDiag();
    const v = videoOf(current), playing = !!v && !v.paused && !v.ended;
    if (cfg.clock && !(playing && cfg.clockHidePlaying)) {
      show('clock', true);
      ui.clock.textContent = new Date().toLocaleTimeString([], { hour: 'numeric', minute: '2-digit', hour12: !cfg.clock24 });
    } else if (ui.clock && ui.clock.className) show('clock', false);
    if (v && v.paused && !v.ended && v.readyState > 1) pausedSince = pausedSince || Date.now(); else pausedSince = 0;
    const dim = cfg.dim && pausedSince && !page && Date.now() - Math.max(pausedSince, lastKey) > cfg.dimAfter * 1000;
    if (dim) { show('dim', true); ui.dim.style.opacity = cfg.dimLevel / 100; } else if (ui.dim && ui.dim.className) show('dim', false);
    if (cfg.stats && v) {
      const q = v.getVideoPlaybackQuality ? v.getVideoPlaybackQuality() : {};
      let ahead = 0;
      for (let i = 0; i < v.buffered.length; i++) if (v.buffered.start(i) <= v.currentTime && v.buffered.end(i) > v.currentTime) ahead = v.buffered.end(i) - v.currentTime;
      show('stats', true);
      ui.stats.textContent = v.videoWidth + 'x' + v.videoHeight + '  ' + v.playbackRate + 'x  buffer ' + ahead.toFixed(1) + ' s\nframes ' + (q.totalVideoFrames || 0) + ', dropped ' + (q.droppedVideoFrames || 0) + '\nad breaks skipped ' + state.adsSkipped;
    } else if (ui.stats && ui.stats.className) show('stats', false);
  });
  setInterval(tick, 1000);
})();
