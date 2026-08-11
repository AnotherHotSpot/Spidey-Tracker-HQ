'use client';

import { useEffect, useRef, useState } from 'react';
import { useDoc } from './DocContext';
import { PAGE_FORMATS } from '@/lib/resume/schema';
import { fontStack } from './design';

/**
 * One sheet of paper.
 *
 * Sized in MILLIMETRES. Upstream computes `mm * 3.78` px — 793.8px for A4 where
 * the true CSS value is 793.7px — and that fraction of a pixel is enough to make
 * the printer emit a blank sheet after every page. Letting the browser convert
 * mm itself removes the whole class of bug.
 *
 * `min-height`, not `height`: content that overruns the page is shown overrunning
 * (with a warning line) rather than clipped. Upstream overflows silently, which
 * is a thing you find out about from the PDF you already sent.
 */
export function Page({ index, children, className = '' }) {
  const { doc, readOnly } = useDoc();
  const m = doc.metadata;
  const fmt = PAGE_FORMATS[m.page.format] ?? PAGE_FORMATS.a4;
  const ref = useRef(null);
  const [overflowing, setOverflowing] = useState(false);

  // Watch the rendered height against the paper.
  //
  // ResizeObserver, never requestAnimationFrame: CLAUDE.md records that this
  // Electron renderer fires ZERO rAF callbacks while reporting a healthy GPU —
  // the OSIRIS black-map incident was exactly that. A rAF-driven measurement
  // loop would simply never run and the warning would never appear.
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    // Compare the RENDERED height against the paper height.
    //
    // Not scrollHeight vs clientHeight: the page box is `min-height` with
    // `overflow: visible`, so it grows to fit its content and those two are
    // always equal — the check silently reported "fits" on a page holding two
    // and a half sheets of content. The paper height is read back from the
    // computed min-height so the mm→px conversion stays the browser's job.
    const check = () => {
      const paper = parseFloat(getComputedStyle(el).minHeight) || 0;
      setOverflowing(paper > 0 && el.offsetHeight - paper > 2);
    };
    check();
    const ro = new ResizeObserver(check);
    ro.observe(el);
    // The observer covers content changes; the window listener covers zoom and
    // pane resizes, which don't always resize the observed element itself.
    window.addEventListener('resize', check);
    return () => { ro.disconnect(); window.removeEventListener('resize', check); };
  }, [fmt.height, children]);

  return (
    <div
      ref={ref}
      data-page={index + 1}
      data-readonly={String(!!readOnly)}
      className={`${className} ${m.page.hideIcons ? 'rr-hide-icons' : ''} ${m.page.hideLinkUnderline ? '' : 'rr-underline-links'}`}
      style={{
        '--rr-page-width': `${fmt.width}mm`,
        '--rr-page-height': `${fmt.height}mm`,
        '--rr-primary': m.design.colors.primary,
        '--rr-text': m.design.colors.text,
        '--rr-bg': m.design.colors.background,
        '--rr-margin-x': `${m.page.marginX}pt`,
        '--rr-margin-y': `${m.page.marginY}pt`,
        '--rr-gap-x': `${m.page.gapX}pt`,
        '--rr-gap-y': `${m.page.gapY}pt`,
        '--rr-line-height': m.typography.body.lineHeight,
        '--rr-font-size': `${m.typography.body.fontSize}pt`,
        '--rr-body-font': fontStack(m.typography.body.fontFamily),
        '--rr-heading-font': fontStack(m.typography.heading.fontFamily),
      }}
    >
      {children}
      {overflowing && <div className="rr-overflow no-print" />}
    </div>
  );
}
