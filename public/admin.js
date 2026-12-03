(() => {
  const $ = (id) => document.getElementById(id);
  try { $('token').value = sessionStorage.getItem('adminToken') || ''; } catch {}

  async function api(method, url, body) {
    const token = $('token').value.trim();
    try { sessionStorage.setItem('adminToken', token); } catch {}
    const res = await fetch(url, { method, headers: { 'Content-Type': 'application/json', 'X-Admin-Token': token }, body: body ? JSON.stringify(body) : undefined });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || 'Hata');
    return data;
  }

  async function load() {
    $('err').textContent = '';
    try {
      const d = await api('GET', '/api/admin/questions');
      $('count').textContent = d.questions.length;
      const tb = $('list'); tb.innerHTML = '';
      for (const q of d.questions) {
        const tr = document.createElement('tr');
        for (const v of [q.id, q.text, 'ABCDEF'[q.correct_index], q.days || '–']) {
          const td = document.createElement('td'); td.textContent = v; td.style.whiteSpace = 'normal'; tr.append(td);
        }
        tb.append(tr);
      }
    } catch (e) { $('err').textContent = e.message; }
  }
  $('loadBtn').addEventListener('click', load);

  $('addForm').addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const f = Object.fromEntries(new FormData(ev.target));
    const options = [f.o0, f.o1, f.o2, f.o3].map((s) => s.trim()).filter(Boolean);
    const correct = 'ABCDEF'.indexOf(f.correct.trim().toUpperCase());
    try {
      const r = await api('POST', '/api/admin/questions', { text: f.text, code: f.code, options, correct, explanation: f.explanation });
      $('addMsg').textContent = `Eklendi (no: ${r.id}).`; ev.target.reset(); load();
    } catch (e) { $('addMsg').textContent = e.message; }
  });

  $('schedForm').addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const f = Object.fromEntries(new FormData(ev.target));
    try { await api('POST', '/api/admin/schedule', { day: f.day, questionId: Number(f.questionId) }); $('schedMsg').textContent = 'Planlandı.'; load(); }
    catch (e) { $('schedMsg').textContent = e.message; }
  });
})();
