'use client';

import { useLayoutEffect, useRef, useState } from 'react';
import { useDoc } from './DocContext';
import { sanitizeHtml, isEmptyHtml } from '@/lib/resume/html';

/*
 * Field-bound editing primitives — the reason click-to-edit works in every
 * template without any template knowing about editing.
 *
 * A ported template writes `<F path="basics.name" ph="Your Name" />` where
 * upstream wrote `{basics.name}`. The substitution is mechanical, and adding a
 * thirteenth template costs nothing in editing support.
 *
 * THE IMPERATIVE-WRITE RULE (inherited from the old Ink component, which had
 * this right): the text of a contentEditable node is written in a layout effect
 * and NEVER passed as React children, and the write is skipped while the node
 * has focus. If React owned the subtree it would re-render mid-edit and drop the
 * caret to the start of the line on every keystroke that changed parent state.
 *
 * EMPTINESS IS NOT CONDITIONAL. Upstream wraps optional fields in
 * `{item.date && <div>…}`. Here an unrendered field is a field the user cannot
 * click to fill in, so everything always renders and empty slots are hidden at
 * PRINT time by `.rr-opt:has(> .rr-f:empty)` in sheet.css. Wrap optional slots
 * in <Opt> and the paper stays clean.
 */

// NOTE: these take `as` and assign it to a local `As`, rather than destructuring
// `{ as: As }` in the parameter list. Same behaviour, but backend/test/
// jsx-refs.test.js — the guard that catches a JSX tag no import ever defined —
// can't see a renamed destructure and reports `<As>` as undefined. A plain local
// keeps that guard honest instead of teaching it an exception.

/** Wrapper for a slot that should vanish on paper when its field is empty. */
export const Opt = ({ as = 'div', className = '', children, ...rest }) => {
  const As = as;
  return <As className={`rr-opt ${className}`} {...rest}>{children}</As>;
};

/** Plain-text field. The workhorse — names, titles, dates, locations. */
export function F({ path, ph = '', className = '', as = 'span', onEnter, transform }) {
  const As = as;
  const { read, commit, readOnly } = useDoc();
  const value = read(path) ?? '';
  const ref = useRef(null);

  useLayoutEffect(() => {
    const el = ref.current;
    if (el && document.activeElement !== el) el.textContent = value;
  }, [value]);

  const readEl = (el) => el.textContent.replace(/\s+/g, ' ').trim();

  return (
    <As
      ref={ref}
      className={`rr-f ${className}`}
      data-ph={ph}
      data-path={path}
      contentEditable={readOnly ? false : 'plaintext-only'}
      suppressContentEditableWarning
      spellCheck={false}
      onKeyDown={(e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          if (onEnter) onEnter(readEl(e.currentTarget));
          else e.currentTarget.blur();
        }
        if (e.key === 'Escape') {
          e.currentTarget.textContent = value;
          e.currentTarget.blur();
        }
      }}
      onBlur={(e) => {
        const next = readEl(e.currentTarget);
        if (next === value) { e.currentTarget.textContent = value; return; }
        commit(path, transform ? transform(next) : next);
      }}
    />
  );
}

/**
 * Rich-text field — the bullet lists and prose that live in `description` and
 * `summary.content`.
 *
 * execCommand is deprecated but it is still the only thing that edits a
 * contentEditable selection in-place without pulling in an editor framework;
 * upstream's answer here is TipTap + ProseMirror, which is a lot of bundle for
 * bold/italic/lists in a local app. If Chromium ever drops it, the fallback is
 * a real editor, not a hand-rolled selection model.
 */
export function FRich({ path, ph = '', className = '' }) {
  const { read, commit, readOnly } = useDoc();
  const value = read(path) ?? '';
  const ref = useRef(null);
  const [focused, setFocused] = useState(false);

  useLayoutEffect(() => {
    const el = ref.current;
    if (el && document.activeElement !== el) el.innerHTML = value;
  }, [value]);

  const exec = (cmd) => {
    document.execCommand(cmd, false, null);
    ref.current?.focus();
  };

  return (
    <div className={`rr-host ${className}`}>
      {focused && !readOnly && (
        <div className="rr-tools" style={{ top: -22 }} onMouseDown={(e) => e.preventDefault()}>
          <button type="button" className="rr-tool" title="Bold (Ctrl+B)" onClick={() => exec('bold')}><b>B</b></button>
          <button type="button" className="rr-tool" title="Italic (Ctrl+I)" onClick={() => exec('italic')}><i>I</i></button>
          <button type="button" className="rr-tool" title="Bulleted list" onClick={() => exec('insertUnorderedList')}>•—</button>
          <button type="button" className="rr-tool" title="Numbered list" onClick={() => exec('insertOrderedList')}>1.</button>
        </div>
      )}
      <div
        ref={ref}
        className="rr-f rr-rich"
        data-ph={ph}
        data-path={path}
        contentEditable={!readOnly}
        suppressContentEditableWarning
        onFocus={() => setFocused(true)}
        onPaste={(e) => {
          // Paste is one of the three untrusted sources of résumé HTML (the
          // others are LLM import and a downloaded rxresu.me JSON). Strip it
          // here as well as server-side — this runs in an Electron renderer.
          e.preventDefault();
          const html = e.clipboardData.getData('text/html');
          const text = e.clipboardData.getData('text/plain');
          if (html) document.execCommand('insertHTML', false, sanitizeHtml(html));
          else document.execCommand('insertText', false, text);
        }}
        onKeyDown={(e) => {
          if (e.key === 'Escape') { e.currentTarget.innerHTML = value; e.currentTarget.blur(); }
        }}
        onBlur={(e) => {
          setFocused(false);
          const raw = e.currentTarget.innerHTML;
          const next = isEmptyHtml(raw) ? '' : sanitizeHtml(raw);
          if (next === value) { e.currentTarget.innerHTML = value; return; }
          commit(path, next);
        }}
      />
    </div>
  );
}

/**
 * A string[] edited as one comma-separated line — skill and interest keywords.
 * Upstream renders these as `keywords.join(", ")`, which is unreachable for
 * editing; typing the list is also just faster than a chip-by-chip UI.
 */
export function FList({ path, ph = 'comma, separated, keywords', className = '', sep = ', ' }) {
  const { read, commit, readOnly } = useDoc();
  const list = read(path) ?? [];
  const value = Array.isArray(list) ? list.join(sep) : '';
  const ref = useRef(null);

  useLayoutEffect(() => {
    const el = ref.current;
    if (el && document.activeElement !== el) el.textContent = value;
  }, [value]);

  return (
    <span
      ref={ref}
      className={`rr-f ${className}`}
      data-ph={ph}
      data-path={path}
      contentEditable={readOnly ? false : 'plaintext-only'}
      suppressContentEditableWarning
      spellCheck={false}
      onKeyDown={(e) => {
        if (e.key === 'Enter') { e.preventDefault(); e.currentTarget.blur(); }
        if (e.key === 'Escape') { e.currentTarget.textContent = value; e.currentTarget.blur(); }
      }}
      onBlur={(e) => {
        const next = e.currentTarget.textContent.split(',').map((s) => s.trim()).filter(Boolean);
        if (next.join(sep) === value) { e.currentTarget.textContent = value; return; }
        commit(path, next);
      }}
    />
  );
}

/**
 * The 0–5 proficiency widget. Not text, so it can't be an <F> — clicking the
 * pip you're already on clears the level, which is the only way to get back to
 * "don't show a rating at all" (0 hides it, per the v5 schema).
 */
export function FLevel({ path, type = 'circle', className = '' }) {
  const { read, commit, readOnly } = useDoc();
  const level = Number(read(path) ?? 0);
  if (type === 'hidden') return null;

  const shape = {
    circle: 'h-[7pt] w-[7pt] rounded-full',
    square: 'h-[7pt] w-[7pt]',
    rectangle: 'h-[5pt] w-[12pt]',
    'rectangle-full': 'h-[5pt] w-[18pt]',
  }[type] ?? 'h-[7pt] w-[7pt] rounded-full';

  if (type === 'progress-bar') {
    return (
      <div className={`rr-level h-[5pt] w-[60pt] ${className}`} style={{ background: 'color-mix(in srgb, var(--rr-primary) 25%, transparent)' }}>
        <div className="h-full bg-rr-primary" style={{ width: `${(level / 5) * 100}%` }} />
      </div>
    );
  }

  return (
    <div className={`rr-level flex items-center gap-[3pt] ${className}`} data-path={path}>
      {Array.from({ length: 5 }, (_, i) => (
        <button
          key={i}
          type="button"
          disabled={readOnly}
          title={`Level ${i + 1} of 5${level === i + 1 ? ' — click again to hide the rating' : ''}`}
          className={`${shape} border border-rr-primary ${level > i ? 'bg-rr-primary' : ''} ${readOnly ? '' : 'cursor-pointer'}`}
          onClick={() => commit(path, level === i + 1 ? 0 : i + 1)}
        />
      ))}
    </div>
  );
}
