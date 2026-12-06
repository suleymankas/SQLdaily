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
    $('userBox').hidden = !u;
    $('authView').hidden = !!u;
    $('quizView').hidden = !u;
    if (u) { $('userName').textContent = `${u.firstName} ${u.lastName}`; loadToday(); }
    loadBoard();
  }

  $('registerForm').addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const form = ev.target;
    const errEl = $('registerError');
    errEl.textContent = '';
    form.querySelectorAll('input').forEach((i) => i.classList.remove('invalid'));
    const btn = form.querySelector('button[type=submit]');
    btn.disabled = true;
    try {
      const data = await api('POST', '/api/register', Object.fromEntries(new FormData(form)));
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
    const h = document.createElement('h3');
    h.textContent = r.correct ? `Doğru! +${r.points} puan` : 'Yanlış cevap';
    const p = document.createElement('p');
    p.textContent = `Süreniz: ${fmtMs(r.elapsedMs)}` + (r.dailyRank ? ` · Bugünkü sıranız: ${r.dailyRank} / ${r.dailyTotal}` : '');
    box.append(h, p);
    if (r.explanation) { const e = document.createElement('p'); e.className = 'muted'; e.textContent = r.explanation; box.append(e); }
    const n = document.createElement('p'); n.className = 'muted'; n.textContent = 'Yeni soru gece 00:00\'da.'; box.append(n);
    const sb = document.createElement('button');
    sb.type = 'button'; sb.className = 'btn primary share-result'; sb.textContent = 'Sonucunu paylaş';
    sb.addEventListener('click', async () => {
      const text = resultShareText(r);
      if (navigator.share) {
        try { await navigator.share({ title: 'SQLdaily', text, url: SITE_URL }); return; }
        catch (e) { if (e.name === 'AbortError') return; }
      }
      const ok = await copyText(`${text}\n${SITE_URL}`);
      sb.textContent = ok ? 'Kopyalandı ✓' : 'Kopyalanamadı';
      setTimeout(() => { sb.textContent = 'Sonucunu paylaş'; }, 2500);
    });
    box.append(sb);
  }

  async function loadToday() {
    $('quizError').textContent = '';
    try {
      const d = await api('GET', '/api/today');
      state.todayKey = d.day;
      $('quizDay').textContent = fmtDay(d.day);
      $('baseP').textContent = d.basePoints;
      $('bonusP').textContent = d.maxSpeedBonus;
      $('bonusW').textContent = d.bonusWindowSec >= 60 ? `${Math.round(d.bonusWindowSec / 60)} dakika` : `${d.bonusWindowSec} saniye`;
      if (d.status === 'not_started') {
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
      loadBoard();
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

  let shareMsgTimer;
  function flash(msg) {
    $('shareMsg').textContent = msg;
    clearTimeout(shareMsgTimer);
    shareMsgTimer = setTimeout(() => { $('shareMsg').textContent = ''; }, 3000);
  }

  // Telefonlarda sistemin paylaş menüsünü açar; yoksa metni panoya kopyalar.
  async function share(text) {
    if (navigator.share) {
      try { await navigator.share({ title: 'SQLdaily', text, url: SITE_URL }); return; }
      catch (e) { if (e.name === 'AbortError') return; }
    }
    flash(await copyText(`${text} ${SITE_URL}`) ? 'Paylaşım metni kopyalandı, istediğin yere yapıştırabilirsin.' : 'Kopyalanamadı: ' + SITE_URL);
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
  $('copyLinkBtn').addEventListener('click', async () => flash(await copyText(SITE_URL) ? 'Bağlantı kopyalandı.' : 'Kopyalanamadı: ' + SITE_URL));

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
    $('periodState').hidden = !nav;
    $('periodState').textContent = d.complete ? 'Tamamlandı' : 'Devam ediyor';

    const tb = $('boardBody');
    tb.innerHTML = '';
    for (const r of d.rows) {
      const tr = document.createElement('tr');
      if (r.isMe) tr.className = 'me';
      const cells = [
        [r.rank <= 3 ? ['🥇', '🥈', '🥉'][r.rank - 1] : r.rank, 'rank'],
        [r.isMe ? `${r.name} (siz)` : r.name, 'name'],
        [r.points, 'num'],
        [`${r.correct}/${r.answered}`, 'num'],
        [fmtMs(r.avgMs), 'num hide-sm'],
      ];
      for (const [v, cls] of cells) { const td = document.createElement('td'); td.textContent = v; if (cls) td.className = cls; tr.append(td); }
      tb.append(tr);
    }
    $('boardEmpty').hidden = d.rows.length > 0;

    const my = $('myRank');
    if (state.user) {
      my.hidden = false;
      my.textContent = d.me
        ? `${d.me.name}, bu dönemde ${d.total} kişi içinde ${d.me.rank}. sıradasınız · ${d.me.points} puan`
        : 'Bu dönemde henüz yanıtınız yok.';
    } else my.hidden = true;
  }

  // ---------- başlangıç ----------
  api('GET', '/api/me').then((d) => setUser(d.user)).catch(() => setUser(null));
  // Gün değişince / sekmeye dönülünce yenile
  document.addEventListener('visibilitychange', () => { if (!document.hidden && state.user) { loadToday(); loadBoard(); } });
})();
