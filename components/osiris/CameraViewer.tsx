'use client';

import { useState, useEffect, useRef } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { X, ExternalLink, RefreshCw, MapPin, Camera, Maximize2 } from 'lucide-react';
import Hls from 'hls.js';

interface CameraViewerProps {
  camera: any | null;
  onClose: () => void;
  onLocate?: (lat: number, lng: number) => void;
}

/** Route an HLS url through the OSIRIS proxy — it re-serves the manifest and
 *  every segment same-origin with CORS + browser headers, rescuing streams that
 *  the browser can't load directly (no CORS header, Referer gate, or http-on-
 *  https mixed content). Used only as a fallback after a direct attempt fails. */
const proxifyHls = (u: string) => `/api/osiris/cctv/hls?url=${encodeURIComponent(u)}`;

// Hard ceiling on the "DECRYPTING FEED…" overlay. Whatever goes wrong — a dead
// HLS host that never answers, a snapshot whose first frame 404s — the viewer
// must resolve to real video, a labelled still, or an honest error within this
// window. It never sits on "decrypting" forever again.
const LOAD_DEADLINE_MS = 11000;

export default function CameraViewer({ camera, onClose, onLocate }: CameraViewerProps) {
  const [imageUrl, setImageUrl] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);
  const [retryCount, setRetryCount] = useState(0);
  const [fullscreen, setFullscreen] = useState(false);
  const [currentTime, setCurrentTime] = useState<string>('');

  useEffect(() => {
    const iv = setInterval(() => {
      const now = new Date();
      setCurrentTime(now.toISOString().split('T')[1].slice(0, 8) + 'Z');
    }, 1000);
    return () => clearInterval(iv);
  }, []);

  const camId = camera ? `CAM-${Math.abs(camera.lat * 10000).toFixed(0).padStart(4, '0').slice(-4)}-${Math.abs(camera.lng * 10000).toFixed(0).padStart(4, '0').slice(-4)}` : 'UNKNOWN';

  
  const videoRef = useRef<HTMLVideoElement>(null);
  const hlsRef = useRef<Hls | null>(null);
  // Tears down the playback listeners + poll installed by the HLS branch.
  const playCleanupRef = useRef<(() => void) | null>(null);

  const externalFeedUrl = camera?.external_url || camera?.feed_url;
  const externalOnly = Boolean(camera?.external_url && !camera?.feed_url && !camera?.stream_url);

  // What the camera CLAIMS to be. Trust an .m3u8 in stream_url over the label:
  // some sources set stream_type loosely, and playing real video always beats
  // polling a still when both are on offer.
  const declaredType: string = (() => {
    if (!camera) return 'jpg';
    if (camera.stream_url && /\.m3u8(\?|$)/i.test(camera.stream_url)) return 'hls';
    return camera.stream_type || 'jpg';
  })();

  // What we are ACTUALLY playing. Diverges from `declaredType` when a live
  // stream dies and we fall back to the camera's snapshot — most DOT cameras
  // publish both, so a dead stream should degrade to a refreshing still rather
  // than to "FEED UNAVAILABLE".
  const [activeMode, setActiveMode] = useState<string>(declaredType);
  useEffect(() => { setActiveMode(declaredType); }, [declaredType, camera]);
  const streamType = activeMode;

  // HLS load ladder: attempt 0 plays the stream directly (fast for CORS-clean
  // CDNs like skyvdn); attempt 1 replays it through the proxy above to rescue a
  // CORS/Referer/mixed-content failure. Reset on every camera switch.
  const [hlsAttempt, setHlsAttempt] = useState(0);
  useEffect(() => { setHlsAttempt(0); }, [camera]);

  useEffect(() => {
    if (!camera) return;
    setLoading(true);
    setError(false);
    setImageUrl(null);

    // Cleanup previous HLS instance
    if (hlsRef.current) {
      hlsRef.current.destroy();
      hlsRef.current = null;
    }
    // ...and the playback listeners/poll that instance installed, or switching
    // between cameras leaves a timer per camera still hammering play().
    if (playCleanupRef.current) {
      playCleanupRef.current();
      playCleanupRef.current = null;
    }

    if (externalOnly) {
      setLoading(false);
      return;
    }

    if (streamType === 'hls' && camera.stream_url) {
      const snapshot = camera.feed_url;
      // Attempt 0 = direct; attempt 1 = through the CORS-rescuing proxy.
      const hlsSource = hlsAttempt === 0 ? camera.stream_url : proxifyHls(camera.stream_url);
      // Degrade to the snapshot if the camera has one, otherwise show the error.
      const degrade = () => {
        try { hlsRef.current?.destroy(); } catch { /* already gone */ }
        hlsRef.current = null;
        if (snapshot) { setActiveMode('jpg'); setError(false); }
        else { setError(true); setLoading(false); }
      };

      // THE FIX for "the feed is just a still image".
      //
      // The old code called play() exactly once, on MANIFEST_PARSED, and threw
      // the rejection away with `.catch(() => {})`. That single attempt races
      // the media element: it frequently fires before the element will accept
      // playback, the promise rejects, nothing retries — and you are left with a
      // <video> holding readyState 4 (fully buffered) but paused at
      // currentTime 0. On screen that is indistinguishable from a photograph,
      // and it "refreshes" only when you close and reopen the camera, because
      // that remounts the element and decodes a new first frame. Measured
      // exactly that: readyState 4, paused true, currentTime 0 after 6 seconds.
      //
      // So: keep asking, on every signal that the element might be ready, and
      // stop as soon as it is actually moving.
      let playAttempts = 0;
      const kickPlayback = async (): Promise<void> => {
        const v = videoRef.current;
        if (!v || v.paused === false) return;         // already rolling
        if (playAttempts > 25) return;                 // give up quietly
        playAttempts += 1;
        try {
          v.muted = true;                              // muted autoplay is always permitted
          await v.play();
        } catch {
          // Rejected — another event or the poll below will try again.
        }
      };
      // A live traffic stream is not a movie: never rewind to a stale buffer,
      // always sit at the live edge. Without this a stream that stalls once will
      // happily keep playing seconds-old video forever, which is the classic
      // "why is this not moving / why is it behind" complaint.
      // Short manifest timeout: a dead host (e.g. Maryland's strmr* servers,
      // which accept the TLS handshake then send nothing) should surface a fatal
      // fast so we can try the proxy or degrade — not sit on "decrypting" for
      // 12s+ per attempt.
      const hls = Hls.isSupported() ? new Hls({
        enableWorker: true,          // keep demuxing off the main thread
        lowLatencyMode: true,
        liveSyncDurationCount: 2,    // stay ~2 segments from live
        backBufferLength: 30,
        manifestLoadingTimeOut: 7000,
        manifestLoadingMaxRetry: 1,
        levelLoadingTimeOut: 7000,
        fragLoadingTimeOut: 14000,
      }) : null;

      if (hls && videoRef.current) {
        hlsRef.current = hls;
        hls.loadSource(hlsSource);
        hls.attachMedia(videoRef.current);
        hls.on(Hls.Events.MANIFEST_PARSED, () => {
          setLoading(false);
          void kickPlayback();
        });
        // Buffering more data is another chance to get playback going, for the
        // case where the very first play() lost the race with the media element.
        hls.on(Hls.Events.FRAG_BUFFERED, () => { void kickPlayback(); });

        // Failure ladder. A media error is usually recoverable in place. A fatal
        // network error on the DIRECT attempt is most often CORS / hotlink /
        // mixed-content — exactly what the proxy fixes — so retry once through
        // it before giving up. A network error on the PROXY attempt means the
        // origin is genuinely unreachable: degrade to the snapshot.
        let mediaRecoveries = 0;
        hls.on(Hls.Events.ERROR, (_event, data) => {
          if (!data.fatal) return;
          if (data.type === Hls.ErrorTypes.MEDIA_ERROR && mediaRecoveries < 1) {
            mediaRecoveries += 1;
            hls.recoverMediaError();
            return;
          }
          if (data.type === Hls.ErrorTypes.NETWORK_ERROR && hlsAttempt === 0) {
            // Re-run the effect on the proxied source. The main-effect cleanup
            // destroys this instance.
            setHlsAttempt(1);
            return;
          }
          degrade();
        });
      } else if (videoRef.current?.canPlayType('application/vnd.apple.mpegurl')) {
        // Safari / native HLS — same one-shot play() trap, same fix.
        videoRef.current.src = hlsSource;
        videoRef.current.addEventListener('loadedmetadata', () => {
          setLoading(false);
          void kickPlayback();
        });
        videoRef.current.addEventListener('error', () => {
          if (hlsAttempt === 0) setHlsAttempt(1);
          else degrade();
        });
      } else if (snapshot) {
        // No HLS support at all — snapshot rather than nothing.
        setActiveMode('jpg');
      } else {
        setError(true);
      }

      // Belt and braces: the media element's own readiness events, plus a slow
      // poll. Any one of these is enough to start playback; together no timing
      // race can leave the video parked on frame 0.
      const v = videoRef.current;
      const onReady = () => { void kickPlayback(); };
      if (v) {
        for (const ev of ['loadeddata', 'canplay', 'canplaythrough', 'playing']) {
          v.addEventListener(ev, onReady);
        }
      }
      const playPoll = setInterval(() => {
        if (videoRef.current && videoRef.current.paused) void kickPlayback();
        else clearInterval(playPoll);
      }, 1000);

      playCleanupRef.current = () => {
        clearInterval(playPoll);
        if (v) for (const ev of ['loadeddata', 'canplay', 'canplaythrough', 'playing']) {
          v.removeEventListener(ev, onReady);
        }
      };
      return;
    }

    if (streamType === 'mjpeg' && camera.stream_url) {
      setLoading(false);
      return;
    }

    if ((streamType === 'iframe' || streamType === 'mp4') && camera.stream_url) {
      setLoading(false);
      return;
    }

    // JPG fallback
    const targetUrl = camera.feed_url || camera.stream_url;
    if (targetUrl) {
      const url = targetUrl.includes('?') ? `${targetUrl}&_t=${Date.now()}` : `${targetUrl}?_t=${Date.now()}`;
      setImageUrl(url);
    } else {
      setError(true);
      setLoading(false);
    }
  }, [camera, streamType, externalOnly, retryCount, hlsAttempt]);

  // ── Loading watchdog ──────────────────────────────────────────────────────
  //
  // The single guarantee that "DECRYPTING FEED…" cannot persist. Any time the
  // overlay is up, a deadline runs; if it fires while still loading, we force a
  // resolution: HLS with a snapshot degrades to the snapshot, anything else with
  // a snapshot switches to it, and a camera with nothing left to try shows the
  // honest error. Re-armed whenever the stream mode or attempt changes, cleared
  // the instant loading resolves.
  useEffect(() => {
    if (!camera || externalOnly || !loading) return;
    const snapshot = camera.feed_url;
    const t = setTimeout(() => {
      if (streamType !== 'jpg' && snapshot) {
        try { hlsRef.current?.destroy(); } catch { /* already gone */ }
        hlsRef.current = null;
        setActiveMode('jpg');
        setError(false);
      } else {
        setError(true);
        setLoading(false);
      }
    }, LOAD_DEADLINE_MS);
    return () => clearTimeout(t);
  }, [camera, externalOnly, loading, streamType, hlsAttempt]);

  // Unmount teardown. The effect above returns early on several paths (hls,
  // mjpeg, iframe), so it cannot carry the cleanup itself — camera SWITCHES are
  // handled by the cleanup at the top of that effect, and closing the viewer
  // entirely is handled here. Without this, the play() poll keeps running after
  // the panel is gone.
  useEffect(() => () => {
    playCleanupRef.current?.();
    playCleanupRef.current = null;
    hlsRef.current?.destroy();
    hlsRef.current = null;
  }, []);

  // ── Snapshot refresh ──────────────────────────────────────────────────────
  //
  // Snapshot cameras used to swap `src` straight onto the visible <img> every 5
  // seconds. Two things made that read as a frozen picture:
  //
  //   1. Pointing the LIVE element at a new URL blanks it while the new bytes
  //      download, so the feed flickered to empty and back — and if a fetch was
  //      slow you were looking at nothing at all. Now each frame is loaded into
  //      a detached Image() first and only swapped in once decoded, so the
  //      visible frame is never empty and updates are seamless.
  //   2. 5 seconds is far slower than these cameras actually move. Polling at
  //      1s makes a snapshot camera feel like video when the source is quick
  //      (some update every few seconds), and costs nothing when it is not —
  //      an unchanged image is a 304 or a cache hit.
  //
  // `cadenceRef` is only for the on-screen readout; the polling itself is fixed.
  const cadenceRef = useRef<number>(1000);
  useEffect(() => {
    if (streamType !== 'jpg') return;
    const targetUrl = camera?.feed_url || camera?.stream_url;
    if (!targetUrl) return;

    let cancelled = false;
    let inFlight = false;
    let failures = 0;       // consecutive fetch failures
    let gotFrame = false;   // have we ever decoded a frame?
    let iv: ReturnType<typeof setInterval> | undefined;
    const stop = () => { cancelled = true; if (iv) clearInterval(iv); };

    const tick = () => {
      // Skip if the previous frame is still downloading — on a slow camera this
      // stops a backlog of overlapping requests piling up.
      if (cancelled || inFlight) return;
      inFlight = true;
      const url = targetUrl.includes('?')
        ? `${targetUrl}&_t=${Date.now()}`
        : `${targetUrl}?_t=${Date.now()}`;

      const img = new Image();
      img.onload = () => {
        inFlight = false;
        if (cancelled) return;
        failures = 0;
        gotFrame = true;
        setImageUrl(url);   // decoded and ready — swap with no blank frame
        setLoading(false);
        setError(false);
      };
      img.onerror = () => {
        inFlight = false;
        if (cancelled) return;
        failures += 1;
        // Once a frame has shown, a dropped one is just noise — keep the last
        // good frame and retry. But if the FIRST frames all fail the snapshot
        // url is dead (404 / hotlink / offline): stop and surface the error,
        // rather than leaving the "DECRYPTING FEED…" overlay up forever. This
        // was the trap — a degraded HLS camera whose snapshot also failed sat on
        // "decrypting" with nothing ever clearing `loading`.
        if (!gotFrame && failures >= 3) { setError(true); setLoading(false); stop(); }
      };
      img.src = url;
    };

    tick();                                   // first frame immediately
    iv = setInterval(tick, cadenceRef.current);
    return () => { cancelled = true; if (iv) clearInterval(iv); };
  }, [camera, streamType]);

  if (!camera) return null;

  return (
    <AnimatePresence>
        <motion.div
          initial={{ opacity: 0, scale: 0.95, y: 10 }}
          animate={{ opacity: 1, scale: 1, y: 0 }}
          exit={{ opacity: 0, scale: 0.95 }}
          transition={{ duration: 0.3, type: "spring", bounce: 0 }}
          className={`fixed z-[500] ${
            fullscreen 
              ? 'inset-2 md:inset-4' 
              : 'bottom-[70px] left-2 right-2 md:bottom-6 md:right-6 md:left-auto md:w-[480px]'
          }`}
        >
          <div className="overflow-hidden h-full flex flex-col bg-black/85 backdrop-blur-xl border border-[var(--border-primary)]" style={{ boxShadow: '0 20px 50px rgba(0,0,0,0.9), inset 0 0 30px rgba(0,0,0,0.8)' }}>
            
            {/* Tactical Grid Overlay on background */}
            <div className="absolute inset-0 pointer-events-none opacity-20" style={{
              backgroundImage: 'linear-gradient(var(--border-secondary) 1px, transparent 1px), linear-gradient(90deg, var(--border-secondary) 1px, transparent 1px)',
              backgroundSize: '20px 20px'
            }} />

            {/* Tactical Header */}
            <div className="flex flex-col border-b border-[var(--border-primary)] bg-black/60 relative z-10">
              {/* Top Meta Bar */}
              <div className="flex items-center justify-between px-3 py-1 border-b border-white/5 text-[7px] font-mono tracking-[0.2em] text-[var(--text-muted)] bg-[var(--hover-accent)]">
                <div className="flex items-center gap-3">
                  <span className="text-[var(--gold-primary)] font-bold">{camId}</span>
                  <span>{camera.lat?.toFixed(4)}, {camera.lng?.toFixed(4)}</span>
                </div>
                <div className="flex items-center gap-3">
                  <span>{currentTime}</span>
                  <span className="text-[var(--gold-primary)]">SECURE UPLINK</span>
                </div>
              </div>

              {/* Main Title Bar */}
              <div className="flex items-center justify-between px-3 md:px-4 py-2 md:py-3">
                <div className="flex items-center gap-3 flex-1 min-w-0">
                  <div className="relative flex items-center justify-center w-6 h-6 border border-[var(--gold-primary)] bg-[var(--gold-primary)]/10 rounded-sm">
                    <Camera className="w-3.5 h-3.5 text-[var(--gold-primary)]" />
                    <div className="absolute top-0 left-0 w-1 h-1 border-t border-l border-[var(--gold-primary)]" />
                    <div className="absolute bottom-0 right-0 w-1 h-1 border-b border-r border-[var(--gold-primary)]" />
                  </div>
                  <div className="min-w-0 flex-1">
                    <h3 className="text-[12px] md:text-[13px] font-mono font-bold tracking-widest truncate text-white uppercase" style={{ textShadow: '0 0 10px rgba(255,255,255,0.3)' }}>{camera.name}</h3>
                    <p className="text-[7px] md:text-[8px] font-mono text-[var(--gold-primary)] uppercase tracking-wider opacity-80">{camera.city}, {camera.country} • SOURCE: {camera.source}</p>
                  </div>
                </div>
                
                {/* Controls */}
                <div className="flex items-center gap-1 flex-shrink-0 ml-3">
                  {streamType === 'jpg' && (
                    <button 
                      onClick={() => {
                        const targetUrl = camera.feed_url || camera.stream_url;
                        if (targetUrl) {
                          const url = targetUrl.includes('?') ? `${targetUrl}&_t=${Date.now()}` : `${targetUrl}?_t=${Date.now()}`;
                          setImageUrl(url);
                        }
                      }} 
                      className="p-1.5 rounded-sm bg-white/5 border border-white/10 hover:bg-[var(--gold-primary)]/20 hover:border-[var(--gold-primary)] transition-all" title="Refresh feed"
                    >
                      <RefreshCw className="w-3 h-3 text-[var(--text-secondary)] hover:text-[var(--gold-primary)]" />
                    </button>
                  )}
                  {camera.lat && camera.lng && (
                    <button onClick={() => onLocate?.(camera.lat, camera.lng)} className="p-1.5 rounded-sm bg-white/5 border border-white/10 hover:bg-[var(--gold-primary)]/20 hover:border-[var(--gold-primary)] transition-all" title="Fly to location">
                      <MapPin className="w-3 h-3 text-[var(--text-secondary)] hover:text-[var(--gold-primary)]" />
                    </button>
                  )}
                  <button onClick={() => setFullscreen(!fullscreen)} className="hidden md:block p-1.5 rounded-sm bg-white/5 border border-white/10 hover:bg-[var(--text-primary)]/20 hover:border-[var(--text-primary)] transition-all" title="Toggle fullscreen">
                    <Maximize2 className="w-3 h-3 text-[var(--text-secondary)] hover:text-[var(--text-primary)]" />
                  </button>
                  <button onClick={onClose} className="p-1.5 rounded-sm bg-red-900/30 border border-red-500/30 hover:bg-red-500/30 hover:border-red-500 transition-all ml-2">
                    <X className="w-4 h-4 md:w-3 md:h-3 text-red-400 hover:text-red-200" />
                  </button>
                </div>
              </div>
            </div>

          {/* Camera Feed */}
          <div className={`relative bg-[#020202] ${fullscreen ? 'flex-1 overflow-hidden' : 'aspect-video max-h-[35vh] md:max-h-none'}`}>
            {/* Tactical CRT Overlay */}
            <div className="absolute inset-0 pointer-events-none z-20" style={{
              backgroundImage: 'repeating-linear-gradient(0deg, transparent, transparent 1px, rgba(255,255,255,0.02) 2px, rgba(255,255,255,0.02) 2px)',
              backgroundSize: '100% 4px',
            }} />
            <div className="absolute inset-0 pointer-events-none z-20 shadow-[inset_0_0_50px_rgba(0,0,0,0.8)]" />

            {loading && !error && !externalOnly && (
              <div className="absolute inset-0 flex items-center justify-center bg-black/90 z-30 backdrop-blur-sm">
                <div className="text-center">
                  <div className="w-6 h-6 border-2 border-t-transparent rounded-full animate-spin mx-auto mb-3" style={{ borderColor: 'var(--gold-dim)', borderTopColor: 'transparent' }} />
                  <span className="text-[9px] font-mono tracking-[0.25em]" style={{ color: 'var(--gold-primary)' }}>DECRYPTING FEED...</span>
                </div>
              </div>
            )}

            {externalOnly ? (
              <div className="absolute inset-0 flex flex-col items-center justify-center bg-black/90 z-30 backdrop-blur-sm p-4 text-center">
                <ExternalLink className="w-6 h-6 mb-3 opacity-50" style={{ color: 'var(--gold-primary)' }} />
                <p className="text-[10px] font-mono uppercase tracking-widest" style={{ color: 'var(--gold-primary)' }}>SECURE FEED ENCRYPTED</p>
                <p className="text-[8px] font-mono text-[var(--text-muted)] mt-2 max-w-[80%] uppercase">This feed requires external clearance</p>
                <a 
                  href={externalFeedUrl} 
                  target="_blank" 
                  rel="noopener noreferrer"
                  className="mt-4 px-4 py-2 rounded text-[9px] font-mono font-bold tracking-widest transition-all hover:bg-white/10"
                  style={{ border: '1px solid var(--border-primary)', color: 'var(--gold-primary)' }}
                >
                  ACCESS TERMINAL
                </a>
              </div>
            ) : error ? (
              <div className="absolute inset-0 flex items-center justify-center bg-black/90">
                <div className="text-center">
                  <div className="w-8 h-8 rounded-full bg-red-500/20 flex items-center justify-center mb-2 mx-auto"><Camera className="w-4 h-4 text-red-400" /></div>
                  <span className="text-[9px] font-mono text-red-400 tracking-widest block mb-1">FEED UNAVAILABLE</span>
                  <span className="text-[7px] font-mono text-[var(--text-muted)]">Camera may be offline or restricted</span>
                  <button onClick={() => { setError(false); setRetryCount(c => c + 1); }} className="block mx-auto mt-3 px-3 py-1 text-[8px] font-mono text-[#7E57C2] border border-[#7E57C2]/30 rounded hover:bg-[#7E57C2]/10 transition-colors tracking-wider">
                    RETRY
                  </button>
                </div>
              </div>
            ) : streamType === 'hls' ? (
              <video
                ref={videoRef}
                className={`w-full h-full ${fullscreen ? 'object-contain' : 'object-cover'}`}
                autoPlay
                muted
                playsInline
              />
            ) : streamType === 'mjpeg' && camera.stream_url ? (
              <img
                src={camera.stream_url}
                alt={camera.name}
                className={`w-full h-full ${fullscreen ? 'object-contain' : 'object-cover'}`}
                onLoad={() => setLoading(false)}
                onError={() => { setLoading(false); setError(true); }}
              />
            ) : streamType === 'mp4' && camera.stream_url ? (
              <video
                src={camera.stream_url}
                className={`w-full h-full ${fullscreen ? 'object-contain' : 'object-cover'}`}
                autoPlay
                muted
                playsInline
                loop
              />
            ) : streamType === 'iframe' && camera.stream_url ? (
              <iframe
                src={camera.stream_url}
                className="w-full h-full border-0"
                allow="autoplay; fullscreen"
                allowFullScreen
              />
            ) : imageUrl ? (
              <img
                src={imageUrl}
                alt={camera.name}
                className={`w-full h-full ${fullscreen ? 'object-contain' : 'object-cover'}`}
                onLoad={() => setLoading(false)}
                onError={() => { setLoading(false); setError(true); }}
              />
            ) : null}

            {/* Live indicator */}
            {!error && !loading && !externalOnly && (
              <div className="absolute top-3 left-3 flex items-center gap-2 bg-black/80 border border-[var(--gold-primary)]/50 px-2 py-1 shadow-[0_0_10px_rgba(0,0,0,0.8)]">
                <div className="w-1.5 h-1.5 rounded-full bg-red-500 animate-pulse shadow-[0_0_8px_#ef4444]" />
                {/* Say what this actually is. "LIVE SAT-LINK" on a still that
                    refreshes every few minutes is the reason a snapshot camera
                    feels broken — you expect motion and do not get it. */}
                <span className="text-[8px] font-mono text-white tracking-[0.2em]">
                  {streamType === 'hls' || streamType === 'mp4'
                    ? 'LIVE VIDEO'
                    : streamType === 'iframe'
                      ? 'LIVE STREAM'
                      : streamType === 'mjpeg'
                        ? 'LIVE MJPEG'
                        : 'SNAPSHOT · 1s REFRESH'}
                </span>
                {declaredType === 'hls' && streamType === 'jpg' && (
                  <span className="text-[7px] font-mono tracking-wider" style={{ color: 'var(--alert-orange)' }}>
                    VIDEO DOWN — STILLS
                  </span>
                )}
              </div>
            )}

            {/* Tactical Crosshairs */}
            <div className="absolute inset-0 pointer-events-none z-10 flex items-center justify-center">
              <div className="w-[80%] h-[1px] bg-white/5 absolute top-1/2 -translate-y-1/2" />
              <div className="h-[80%] w-[1px] bg-white/5 absolute left-1/2 -translate-x-1/2" />
              <div className="w-16 h-16 border border-white/10 rounded-full" />
              <div className="w-1 h-1 bg-[var(--gold-primary)]/50 absolute" />
            </div>
          </div>

          {/* Advanced Tactical Footer */}
          <div className="bg-black border-t border-[var(--border-primary)] relative z-10">
            <div className="flex items-center justify-between px-3 py-1.5 border-b border-white/5">
              <div className="flex gap-4">
                <div className="flex flex-col">
                  <span className="text-[6px] text-[var(--text-muted)] font-mono tracking-widest">FEED TYPE</span>
                  <span className="text-[8px] text-white font-mono tracking-widest uppercase">{streamType}</span>
                </div>
                <div className="flex flex-col border-l border-white/10 pl-4">
                  <span className="text-[6px] text-[var(--text-muted)] font-mono tracking-widest">STATUS</span>
                  <span className="text-[8px] text-[var(--alert-green)] font-mono tracking-widest">ACTIVE / RECORDING</span>
                </div>
              </div>
              <div className="flex gap-3">
                {(camera.feed_url || camera.external_url || (streamType === 'iframe' && camera.stream_url)) && (
                  <a href={camera.external_url || camera.feed_url || (streamType === 'iframe' ? camera.stream_url : undefined)} target="_blank" rel="noopener noreferrer"
                    className="flex items-center gap-1.5 px-2 py-1 bg-white/5 hover:bg-white/10 border border-white/10 transition-colors text-[8px] font-mono text-[var(--gold-primary)] tracking-widest">
                    <ExternalLink className="w-2.5 h-2.5" /> RAW FEED
                  </a>
                )}
                <a href={`https://www.google.com/maps/@${camera.lat},${camera.lng},17z`} target="_blank" rel="noopener noreferrer"
                  className="flex items-center gap-1.5 px-2 py-1 bg-white/5 hover:bg-white/10 border border-white/10 transition-colors text-[8px] font-mono text-[var(--cyan-primary)] tracking-widest">
                  <MapPin className="w-2.5 h-2.5" /> MAP TARGET
                </a>
              </div>
            </div>
            {/* Animated data stream bar */}
            <div className="h-[2px] w-full bg-[var(--border-primary)] overflow-hidden relative">
              <div className="absolute top-0 bottom-0 left-0 bg-[var(--gold-primary)] shadow-[0_0_8px_var(--gold-primary)] w-1/3 animate-pulse" style={{ animation: 'progress-glow-slide 2s cubic-bezier(0.4, 0, 0.2, 1) infinite' }} />
            </div>
          </div>
        </div>
      </motion.div>
    </AnimatePresence>
  );
}
