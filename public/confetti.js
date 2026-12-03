// Doğru cevaptan sonra ekrana konfeti yağdırır. Harici kütüphane kullanmaz.
// "Hareketi azalt" ayarı açık cihazlarda çalışmaz.
window.confetti = (() => {
  const COLORS = ['#cc2927', '#2563eb', '#16a34a', '#facc15', '#a855f7', '#f97316', '#06b6d4'];
  return function confetti({ count = 160, duration = 3500 } = {}) {
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const canvas = document.createElement('canvas');
    canvas.setAttribute('aria-hidden', 'true');
    canvas.style.cssText = 'position:fixed;inset:0;width:100%;height:100%;pointer-events:none;z-index:9999';
    document.body.appendChild(canvas);
    const ctx = canvas.getContext('2d');
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    let W, H;
    const resize = () => { W = innerWidth; H = innerHeight; canvas.width = W * dpr; canvas.height = H * dpr; ctx.setTransform(dpr, 0, 0, dpr, 0, 0); };
    resize();
    addEventListener('resize', resize);

    // İki alt köşeden yukarı doğru fırlatılır, sonra yerçekimiyle düşer
    const parts = Array.from({ length: count }, (_, i) => {
      const left = i % 2 === 0;
      const angle = (left ? -60 : -120) * Math.PI / 180 + (Math.random() - 0.5) * 0.9;
      const speed = (H * 0.022) + Math.random() * (H * 0.018);
      return {
        x: left ? W * 0.05 : W * 0.95, y: H * 0.95,
        vx: Math.cos(angle) * speed, vy: Math.sin(angle) * speed,
        w: 6 + Math.random() * 6, h: 8 + Math.random() * 8,
        rot: Math.random() * Math.PI, vr: (Math.random() - 0.5) * 0.3,
        tilt: Math.random() * Math.PI, vt: 0.05 + Math.random() * 0.1,
        color: COLORS[(Math.random() * COLORS.length) | 0],
        circle: Math.random() < 0.25,
      };
    });

    const start = performance.now();
    let last = start;
    function frame(now) {
      const dt = Math.min((now - last) / 16.67, 3); last = now;
      const t = now - start;
      ctx.clearRect(0, 0, W, H);
      const fade = t > duration - 800 ? Math.max(0, (duration - t) / 800) : 1;
      for (const p of parts) {
        p.vx *= 0.985 ** dt; p.vy = p.vy * 0.985 ** dt + 0.35 * dt;
        p.x += p.vx * dt; p.y += p.vy * dt; p.rot += p.vr * dt; p.tilt += p.vt * dt;
        ctx.save();
        ctx.globalAlpha = fade;
        ctx.translate(p.x, p.y); ctx.rotate(p.rot);
        ctx.fillStyle = p.color;
        if (p.circle) { ctx.beginPath(); ctx.arc(0, 0, p.w / 2, 0, Math.PI * 2); ctx.fill(); }
        else ctx.fillRect(-p.w / 2, -p.h / 2 * Math.abs(Math.cos(p.tilt)), p.w, p.h * Math.abs(Math.cos(p.tilt)));
        ctx.restore();
      }
      if (t < duration) requestAnimationFrame(frame);
      else { removeEventListener('resize', resize); canvas.remove(); }
    }
    requestAnimationFrame(frame);
  };
})();
