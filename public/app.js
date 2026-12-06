(() => {
  'use strict';
  const $ = (id) => document.getElementById(id);
  const LETTERS = ['A', 'B', 'C', 'D', 'E', 'F'];
  const state = { user: null, period: 'day', offset: 0, timerId: null };

  async function api(method, url, body) {
    const res = await fetch(url, {
      method,
      headers: body ? { 'Content-Type': 'application/json' } : {},
      body: body ? JSON.stringify(body) : undefined,
      credentials: 'same-origin',
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) { const e = new Error(data.error || 'Bir hata oluştu.'); e.field = data.field; e.status = res.status; throw e; }
    return data;
  }

  const fmtMs = (ms) => {
    if (ms == null) return '–';
    const s = ms / 1000;
    if (s < 60) return s.toFixed(1).replace('.', ',') + ' sn';
    const m = Math.floor(s / 60);
    return `${m} dk ${Math.round(s - m * 60)} sn`;
  };
  const fmtClock = (ms) => {
    const t = Math.max(0, ms) / 1000;
    const m = Math.floor(t / 60), s = t - m * 60;
    return `${String(m).padStart(2, '0')}:${s.toFixed(1).padStart(4, '0')}`;
  };
  const fmtDay = (k) => new Date(k + 'T12:00:00Z').toLocaleDateString('tr-TR', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });

  // ---------- oturum ----------
  function setUser(u) {
    state.user = u;
    // Eski (ad-soyad ile kayıtlı) kullanıcı önce kullanıcı adı seçer
    const ready = !!(u && u.username);
    $('authView').hidden = ready;
    $('quizView').hidden = !ready;
    $('authTitle').textContent = u && !u.username ? 'Kullanıcı adını seç' : 'Her gün bir SQL sorusu';
    if (ready) loadToday();
    loadBoard();
  }

  // ---------- ana sekmeler: kaydırmalı sayfalar ----------
  // Sayfanın herhangi bir yerinde sağa/sola sürükleme algılanır; her harekette en fazla bir sayfa geçilir.
  const VIEWS = { quiz: 'soru', board: 'siralama', invite: 'davet' };
  const ORDER = Object.keys(VIEWS);
  const pager = $('pager'), track = $('track'), nav = $('nav');
  const panels = ORDER.map((k) => $('view-' + k));
  const tabs = ORDER.map((k) => document.querySelector(`[data-view="${k}"]`));
  let current = 0;

  const step = () => panels[0].offsetWidth + parseFloat(getComputedStyle(track).columnGap || 0);
  const fitHeight = () => { pager.style.height = panels[current].offsetHeight + 'px'; };

  // offset: sürüklenen piksel (sağa +)
  function render(offset = 0, animate = true) {
    pager.classList.toggle('anim', animate);
    nav.classList.toggle('anim', animate);
    track.style.setProperty('--x', `${-current * step() + offset}px`);
    nav.style.setProperty('--p', current - offset / step());
  }

  function goTo(v, animate = true) {
    const i = typeof v === 'number' ? v : Math.max(0, ORDER.indexOf(v));
    const changed = i !== current;
    current = Math.min(ORDER.length - 1, Math.max(0, i));
    tabs.forEach((t, j) => { t.classList.toggle('active', j === current); t.setAttribute('aria-selected', j === current); });
    panels.forEach((p, j) => { p.inert = j !== current; });
    nav.style.setProperty('--ic', getComputedStyle(tabs[current]).getPropertyValue('--c'));
    history.replaceState(null, '', current === 0 ? location.pathname : '#' + VIEWS[ORDER[current]]);
    render(0, animate);
    fitHeight();
    if (changed && ORDER[current] === 'board') loadBoard();
  }

  // Yatay kaydırılabilen bir öğe (ör. uzun SQL kodu) içinde başlayan hareketi ona bırak
  const scrollsX = (el) => {
    for (; el && el !== document.body; el = el.parentElement) {
      if (el.scrollWidth > el.clientWidth + 1 && /(auto|scroll)/.test(getComputedStyle(el).overflowX)) return true;
    }
    return false;
  };

  let drag = null;
  document.addEventListener('touchstart', (e) => {
    if (e.touches.length !== 1 || scrollsX(e.target)) { drag = null; return; }
    const t = e.touches[0];
    drag = { x: t.clientX, y: t.clientY, t: performance.now(), dx: 0, axis: null };
  }, { passive: true });

  document.addEventListener('touchmove', (e) => {
    if (!drag) return;
    const t = e.touches[0];
    const dx = t.clientX - drag.x, dy = t.clientY - drag.y;
    if (!drag.axis) {
      if (Math.abs(dx) < 8 && Math.abs(dy) < 8) return;
      drag.axis = Math.abs(dx) > Math.abs(dy) ? 'x' : 'y'; // önce hangi yöne gidildiyse ona kilitlen
    }
    if (drag.axis !== 'x') return;
    // İlk/son sayfada kenara doğru çekince yay gibi direnç
    const atEdge = (dx > 0 && current === 0) || (dx < 0 && current === ORDER.length - 1);
    drag.dx = atEdge ? dx * 0.3 : Math.max(-step(), Math.min(step(), dx));
    drag.v = dx / Math.max(1, performance.now() - drag.t);
    render(drag.dx, false);
  }, { passive: true });

  const endDrag = () => {
    if (!drag || drag.axis !== 'x') { drag = null; return; }
    const { dx, v } = drag;
    drag = null;
    // Yeterince uzun ya da hızlı kaydırıldıysa yalnızca bir sayfa ilerle
    const dir = Math.abs(dx) > step() * 0.22 || Math.abs(v) > 0.45 ? -Math.sign(dx) : 0;
    goTo(current + dir);
  };
  document.addEventListener('touchend', endDrag);
  document.addEventListener('touchcancel', endDrag);

  // Dokunmatik yüzey (trackpad) ile yatay kaydırma: her harekette bir sayfa
  let wheelLock = 0, wheelSum = 0;
  window.addEventListener('wheel', (e) => {
    if (Math.abs(e.deltaX) <= Math.abs(e.deltaY) || scrollsX(e.target)) return;
    e.preventDefault();
    const now = performance.now();
    if (now < wheelLock) return;
    wheelSum += e.deltaX;
    if (Math.abs(wheelSum) > 40) { goTo(current + Math.sign(wheelSum)); wheelSum = 0; wheelLock = now + 600; }
  }, { passive: false });

  // Klavye: sol/sağ ok (yazı alanında değilken)
  document.addEventListener('keydown', (e) => {
    if (/INPUT|TEXTAREA|SELECT/.test(document.activeElement?.tagName || '')) return;
    if (e.key === 'ArrowRight') goTo(current + 1);
    else if (e.key === 'ArrowLeft') goTo(current - 1);
  });

  // İçerik değişince (soru açıldı, sonuç geldi...) yükseklik uyar; ekran dönünce konum düzelir
  panels.forEach((p) => new ResizeObserver(fitHeight).observe(p));
  window.addEventListener('resize', () => { render(0, false); fitHeight(); });

  const viewFromHash = () => ORDER.find((k) => '#' + VIEWS[k] === location.hash) || 'quiz';
  const showView = (v) => goTo(v, false);
  tabs.forEach((t) => t.addEventListener('click', () => goTo(t.dataset.view)));
  window.addEventListener('hashchange', () => goTo(viewFromHash()));

  $('registerForm').addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const form = ev.target;
    const errEl = $('registerError');
    errEl.textContent = '';
    form.querySelectorAll('input').forEach((i) => i.classList.remove('invalid'));
    const btn = form.querySelector('button[type=submit]');
    btn.disabled = true;
    try {
      const url = state.user && !state.user.username ? '/api/username' : '/api/register';
      const data = await api('POST', url, Object.fromEntries(new FormData(form)));
      form.reset();
      setUser(data.user);
    } catch (e) {
      errEl.textContent = e.message;
      if (e.field && form.elements[e.field]) { form.elements[e.field].classList.add('invalid'); form.elements[e.field].focus(); }
    } finally { btn.disabled = false; }
  });

  // ---------- günün sorusu ----------
  function stopTimer() { if (state.timerId) cancelAnimationFrame(state.timerId); state.timerId = null; }
  function startTimer(startedAt, serverNow) {
    stopTimer();
    const localStart = Date.now() - (serverNow - startedAt);
    $('timer').hidden = false;
    const tick = () => { $('timer').textContent = fmtClock(Date.now() - localStart); state.timerId = requestAnimationFrame(tick); };
    tick();
  }

  function renderQuestion(question, result) {
    $('quizIntro').hidden = true;
    $('quizBody').hidden = false;
    $('qText').textContent = question.text;
    $('qCode').hidden = !question.code;
    $('qCode').textContent = question.code || '';
    const ol = $('qOptions');
    ol.innerHTML = '';
    question.options.forEach((opt, i) => {
      const li = document.createElement('li');
      const b = document.createElement('button');
      b.type = 'button';
      const l = document.createElement('span'); l.className = 'letter'; l.textContent = LETTERS[i];
      const t = document.createElement('span'); t.textContent = opt;
      b.append(l, t);
      b.addEventListener('click', () => answer(i));
      li.append(b); ol.append(li);
    });
    if (result) renderResult(result);
  }

  function renderResult(r) {
    stopTimer();
    $('timer').hidden = false;
    $('timer').textContent = fmtClock(r.elapsedMs);
    const btns = $('qOptions').querySelectorAll('button');
    btns.forEach((b, i) => {
      b.disabled = true;
      if (i === r.correctIndex) b.classList.add('correct');
      else if (i === r.choice) b.classList.add('wrong');
    });
    const box = $('qResult');
    box.hidden = false;
    box.className = 'result ' + (r.correct ? 'ok' : 'bad');
    box.innerHTML = '';
    const head = document.createElement('div'); head.className = 'result-head';
    const h = document.createElement('h3');
    h.textContent = r.correct ? `Doğru! +${r.points} puan` : 'Yanlış';
    const sb = document.createElement('button');
    sb.type = 'button'; sb.className = 'mini-share'; sb.title = 'Sonucunu paylaş'; sb.setAttribute('aria-label', 'Sonucunu paylaş');
    sb.innerHTML = SHARE_SVG;
    sb.addEventListener('click', () => share(resultShareText(r), '\n'));
    head.append(h, sb);
    const p = document.createElement('p');
    p.className = 'muted';
    p.textContent = fmtMs(r.elapsedMs) + (r.dailyRank ? ` · Bugün ${r.dailyRank}. / ${r.dailyTotal}` : '');
    box.append(head, p);
    if (r.explanation) { const e = document.createElement('p'); e.className = 'explain'; e.textContent = r.explanation; box.append(e); }
  }

  async function loadToday() {
    $('quizError').textContent = '';
    try {
      const d = await api('GET', '/api/today');
      state.todayKey = d.day;
      $('quizDay').textContent = fmtDay(d.day);
      if (d.status === 'not_started') {
        stopTimer(); $('timer').hidden = true;
        $('quizIntro').hidden = false; $('quizBody').hidden = true; $('qResult').hidden = true;
      } else if (d.status === 'in_progress') {
        $('qResult').hidden = true;
        renderQuestion(d.question);
        startTimer(d.startedAt, d.serverNow);
      } else {
        renderQuestion(d.question, d.result);
      }
    } catch (e) {
      if (e.status === 401) return setUser(null);
      $('quizError').textContent = e.message;
    }
  }

  $('startBtn').addEventListener('click', async () => {
    $('startBtn').disabled = true;
    try {
      const d = await api('POST', '/api/today/start', {});
      $('qResult').hidden = true;
      renderQuestion(d.question);
      startTimer(d.startedAt, d.serverNow);
    } catch (e) { $('quizError').textContent = e.message; loadToday(); }
    finally { $('startBtn').disabled = false; }
  });

  async function answer(i) {
    $('qOptions').querySelectorAll('button').forEach((b) => { b.disabled = true; });
    try {
      const d = await api('POST', '/api/today/answer', { choice: i });
      renderResult(d.result);
      if (d.result.correct && window.confetti) window.confetti();
      state.period = 'day'; state.offset = 0; syncTabs();
    } catch (e) {
      $('quizError').textContent = e.message;
      loadToday();
    }
  }

  // ---------- paylaş ----------
  const SITE_URL = location.origin + '/';
  const INVITE_TEXT = 'Her gün bir SQL Server sorusu: SQLdaily\'de benimle yarış!';

  function setShareLinks(text) {
    const full = `${text} ${SITE_URL}`;
    $('shareWa').href = 'https://wa.me/?text=' + encodeURIComponent(full);
    $('shareX').href = 'https://x.com/intent/post?text=' + encodeURIComponent(text) + '&url=' + encodeURIComponent(SITE_URL);
    $('shareTg').href = 'https://t.me/share/url?url=' + encodeURIComponent(SITE_URL) + '&text=' + encodeURIComponent(text);
  }

  async function copyText(t) {
    try { await navigator.clipboard.writeText(t); return true; }
    catch {
      const ta = document.createElement('textarea');
      ta.value = t; ta.setAttribute('readonly', ''); ta.style.position = 'fixed'; ta.style.opacity = '0';
      document.body.append(ta); ta.select();
      let ok = false; try { ok = document.execCommand('copy'); } catch {}
      ta.remove(); return ok;
    }
  }

  const SHARE_SVG = '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="18" cy="5" r="3"/><circle cx="6" cy="12" r="3"/><circle cx="18" cy="19" r="3"/><path d="M8.6 13.5l6.8 4M15.4 6.5l-6.8 4"/></svg>';

  let toastTimer;
  function toast(msg) {
    const t = $('toast');
    t.textContent = msg; t.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => t.classList.remove('show'), 2200);
  }

  // Telefonlarda sistemin paylaş menüsünü açar; yoksa metni panoya kopyalar.
  async function share(text, sep = ' ') {
    if (navigator.share) {
      try { await navigator.share({ title: 'SQLdaily', text, url: SITE_URL }); return; }
      catch (e) { if (e.name === 'AbortError') return; }
    }
    toast(await copyText(text + sep + SITE_URL) ? 'Kopyalandı' : 'Kopyalanamadı');
  }

  // Cevabı ele vermeden sonucu anlatan metin
  function resultShareText(r) {
    const day = fmtDay(state.todayKey);
    const line = r.correct ? `✅ Doğru · ${fmtMs(r.elapsedMs)} · +${r.points} puan` : `❌ Bu sefer olmadı · ${fmtMs(r.elapsedMs)}`;
    const rank = r.dailyRank ? ` · Bugün ${r.dailyRank}/${r.dailyTotal}. sıradayım` : '';
    return `SQLdaily ${day}\n${line}${rank}\nSen kaç saniyede çözersin?`;
  }

  setShareLinks(INVITE_TEXT);
  $('shareBtn').addEventListener('click', () => share(INVITE_TEXT));
  $('copyLinkBtn').addEventListener('click', async () => toast(await copyText(SITE_URL) ? 'Bağlantı kopyalandı' : 'Kopyalanamadı'));

  // ---------- sıralama ----------
  function syncTabs() {
    document.querySelectorAll('[data-period]').forEach((t) => t.classList.toggle('active', t.dataset.period === state.period));
  }
  document.querySelectorAll('[data-period]').forEach((t) => t.addEventListener('click', () => {
    state.period = t.dataset.period; state.offset = 0; syncTabs(); loadBoard();
  }));
  $('prevPeriod').addEventListener('click', () => { state.offset++; loadBoard(); });
  $('nextPeriod').addEventListener('click', () => { if (state.offset > 0) { state.offset--; loadBoard(); } });

  async function loadBoard() {
    let d;
    try { d = await api('GET', `/api/leaderboard?period=${state.period}&offset=${state.offset}`); }
    catch { return; }
    const nav = state.period !== 'all';
    $('prevPeriod').style.visibility = nav ? 'visible' : 'hidden';
    $('nextPeriod').style.visibility = nav ? 'visible' : 'hidden';
    $('nextPeriod').disabled = state.offset === 0;
    $('periodLabel').textContent = d.label;

    const tb = $('boardBody');
    tb.innerHTML = '';
    for (const r of d.rows) {
      const tr = document.createElement('tr');
      if (r.isMe) tr.className = 'me';
      const cells = [
        [r.rank <= 3 ? ['🥇', '🥈', '🥉'][r.rank - 1] : r.rank, 'rank'],
        [r.isMe ? `${r.name} (sen)` : r.name, 'name'],
        [r.points, 'num'],
        [`${r.correct}/${r.answered}`, 'num'],
      ];
      for (const [v, cls] of cells) { const td = document.createElement('td'); td.textContent = v; if (cls) td.className = cls; tr.append(td); }
      tb.append(tr);
    }
    $('boardEmpty').hidden = d.rows.length > 0;

    const my = $('myRank');
    my.hidden = !(state.user && d.me);
    if (d.me) {
      my.innerHTML = '';
      const a = document.createElement('span'); a.innerHTML = '<strong></strong> / ' ; a.firstChild.textContent = `${d.me.rank}.`; a.append(String(d.total));
      const b = document.createElement('span'); b.textContent = `${d.me.points} puan`;
      my.append(a, b);
    }
  }

  // ---------- başlangıç ----------
  showView(viewFromHash());
  api('GET', '/api/me').then((d) => setUser(d.user)).catch(() => setUser(null));
  // Gün değişince / sekmeye dönülünce yenile
  document.addEventListener('visibilitychange', () => { if (!document.hidden && state.user) { loadToday(); loadBoard(); } });
})();
