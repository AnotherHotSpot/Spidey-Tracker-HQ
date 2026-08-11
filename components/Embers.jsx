'use client';

import { useEffect, useRef } from 'react';

// Ambient particles drifting up from the bottom — web-red and electric-blue
// motes (the Spidey take on the old embers), drawn on a full-viewport canvas
// behind the app. Respects prefers-reduced-motion (renders nothing).
export default function Embers() {
  const ref = useRef(null);

  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (reduce) return;

    const ctx = canvas.getContext('2d');
    let raf;
    let w = 0;
    let h = 0;
    let dpr = Math.min(window.devicePixelRatio || 1, 2);

    const COUNT = 28;
    const particles = [];
    let lastDraw = 0;

    function resize() {
      dpr = Math.min(window.devicePixelRatio || 1, 2);
      w = canvas.clientWidth;
      h = canvas.clientHeight;
      canvas.width = Math.floor(w * dpr);
      canvas.height = Math.floor(h * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    }

    function spawn(atBottom) {
      return {
        x: Math.random() * w,
        y: atBottom ? h + Math.random() * 30 : Math.random() * h,
        r: Math.random() * 1.8 + 0.7,
        vy: Math.random() * 0.5 + 0.22,
        vx: (Math.random() - 0.5) * 0.28,
        // two-hue swarm: mostly tracker-cyan (~195°), a few spidey red (~350°)
        // — flipped for the Spidey Tracker skin, whose map glows icy.
        hue: Math.random() < 0.3 ? 345 + Math.random() * 15 : 190 + Math.random() * 14,
        phase: Math.random() * Math.PI * 2,
        drift: Math.random() * 0.6 + 0.4,
      };
    }

    resize();
    for (let i = 0; i < COUNT; i++) particles.push(spawn(false));

    function onVisibility() {
      if (document.hidden) {
        cancelAnimationFrame(raf);
        raf = null;
      } else if (!raf) {
        tick();
      }
    }

    function tick(ts) {
      raf = requestAnimationFrame(tick);
      if (ts - lastDraw < 33) return; // throttle to ~30fps to save battery
      lastDraw = ts;
      ctx.clearRect(0, 0, w, h);
      ctx.globalCompositeOperation = 'lighter';
      for (const p of particles) {
        p.phase += 0.04;
        p.y -= p.vy;
        p.x += p.vx + Math.sin(p.phase) * 0.18 * p.drift;
        if (p.y < -12) Object.assign(p, spawn(true));

        const flicker = 0.45 + Math.sin(p.phase * 1.7) * 0.3;
        const rad = p.r * 4.5;
        const g = ctx.createRadialGradient(p.x, p.y, 0, p.x, p.y, rad);
        g.addColorStop(0, `hsla(${p.hue}, 100%, 62%, ${flicker})`);
        g.addColorStop(0.4, `hsla(${p.hue}, 100%, 52%, ${flicker * 0.4})`);
        g.addColorStop(1, `hsla(${p.hue}, 100%, 50%, 0)`);
        ctx.fillStyle = g;
        ctx.beginPath();
        ctx.arc(p.x, p.y, rad, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.globalCompositeOperation = 'source-over';
    }
    raf = requestAnimationFrame(tick);

    window.addEventListener('resize', resize);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener('resize', resize);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, []);

  return <canvas ref={ref} className="embers" aria-hidden="true" />;
}
