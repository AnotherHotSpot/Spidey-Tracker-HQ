'use client';

import { useEffect, useRef } from 'react';
import { HoloFace as Renderer } from './holoRenderer';

// React shell around the Three.js hologram renderer. Feeds it state + audio
// level as props change; owns the canvas lifecycle, resize, and pointer look-at.
// `levelRef` (a ref whose .current is 0..1) is polled every frame by the
// renderer so per-frame audio never triggers a React render. `state` is a
// prop because it changes only a few times per interaction.
export default function HoloFace({ state = 'idle', levelRef, theme = 'holo', className }) {
  const canvasRef = useRef(null);
  const rendererRef = useRef(null);

  useEffect(() => {
    // Created ONCE — theme flips recolor in place via setTheme below, because
    // rebuilding the renderer re-parses the model and flashes the stand-in.
    const r = new Renderer(canvasRef.current, { theme });
    rendererRef.current = r;
    let raf;
    const pump = () => { if (levelRef) r.setLevel(levelRef.current || 0); raf = requestAnimationFrame(pump); };
    raf = requestAnimationFrame(pump);
    const ro = new ResizeObserver(() => r.resize());
    ro.observe(canvasRef.current);
    const onMove = (e) => {
      const rect = canvasRef.current.getBoundingClientRect();
      r.setPointer(
        ((e.clientX - rect.left) / rect.width) * 2 - 1,
        ((e.clientY - rect.top) / rect.height) * 2 - 1
      );
    };
    window.addEventListener('pointermove', onMove);
    return () => {
      cancelAnimationFrame(raf); ro.disconnect();
      window.removeEventListener('pointermove', onMove); r.dispose();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => { rendererRef.current?.setTheme(theme); }, [theme]);
  useEffect(() => { rendererRef.current?.setState(state); }, [state]);

  return <canvas ref={canvasRef} className={className} style={{ width: '100%', height: '100%', display: 'block' }} />;
}
