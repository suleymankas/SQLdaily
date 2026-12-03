// Takvim hesapları "YYYY-MM-DD" gün anahtarları üzerinde yapılır.
// Gün anahtarı yarışmanın saat diliminde (varsayılan Europe/Istanbul) hesaplanır.

const AYLAR = ['Ocak', 'Şubat', 'Mart', 'Nisan', 'Mayıs', 'Haziran', 'Temmuz',
  'Ağustos', 'Eylül', 'Ekim', 'Kasım', 'Aralık'];

export function dayKey(ts, timeZone) {
  return new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' })
    .format(new Date(ts));
}

const toDate = (k) => new Date(k + 'T00:00:00Z');
const toKey = (d) => d.toISOString().slice(0, 10);
const addDays = (k, n) => { const d = toDate(k); d.setUTCDate(d.getUTCDate() + n); return toKey(d); };
const fmt = (k) => { const d = toDate(k); return `${d.getUTCDate()} ${AYLAR[d.getUTCMonth()]} ${d.getUTCFullYear()}`; };

export const PERIODS = ['day', 'week', 'month', 'year', 'all'];

/** offset: 0 = içinde bulunulan dönem, 1 = bir önceki, ... */
export function periodRange(period, today, offset = 0) {
  offset = Math.max(0, Math.floor(offset) || 0);
  switch (period) {
    case 'day': {
      const k = addDays(today, -offset);
      return { from: k, to: k, label: fmt(k), complete: offset > 0 };
    }
    case 'week': {
      const dow = (toDate(today).getUTCDay() + 6) % 7; // Pazartesi = 0
      const from = addDays(today, -dow - 7 * offset);
      const to = addDays(from, 6);
      return { from, to, label: `${fmt(from)} – ${fmt(to)}`, complete: offset > 0 };
    }
    case 'month': {
      const d = toDate(today);
      const first = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() - offset, 1));
      const last = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0));
      return { from: toKey(first), to: toKey(last), label: `${AYLAR[first.getUTCMonth()]} ${first.getUTCFullYear()}`, complete: offset > 0 };
    }
    case 'year': {
      const y = toDate(today).getUTCFullYear() - offset;
      return { from: `${y}-01-01`, to: `${y}-12-31`, label: String(y), complete: offset > 0 };
    }
    case 'all':
      return { from: '0000-01-01', to: '9999-12-31', label: 'Tüm zamanlar', complete: false };
    default:
      throw new Error('Geçersiz dönem');
  }
}
