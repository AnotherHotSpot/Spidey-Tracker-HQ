'use client';

import { useDoc } from '../DocContext';
import { Page } from '../Page';
import { Section, ContactRow, Picture } from '../kit';
import { F, Opt } from '../fields';
import { DEFAULT_TEMPLATE } from '@/lib/resume/schema';

/*
 * The ported Reactive Resume templates (pass 1: the five single-column ones).
 *
 * Each is a thin file because the kit carries the structure — these supply the
 * LOOK: header arrangement, heading treatment, rules, alignment. Upstream's
 * versions are ~550 lines apiece for the same result, because every one of them
 * re-declares Section/Rating/Link/LinkedEntity/Header from scratch.
 *
 * These five ignore the sidebar column entirely and concatenate
 * [...main, ...sidebar] into one flow, exactly as upstream does. The seven
 * two-column templates (azurill, ditto, pikachu, gengar, glalie, chikorita,
 * leafish) come in pass 2 and need the `group-[.sidebar]:` machinery plus a
 * configurable sidebar width.
 *
 * PORTING RULES applied throughout (see the plan in the header of kit.jsx):
 *   - `{item.x}` becomes <F path=… />, so every field is click-to-edit.
 *   - Upstream's `{x && <div>…}` emptiness conditionals are DELETED and the slot
 *     wrapped in <Opt>; an unrendered field can't be clicked to fill in, so it
 *     always renders and is hidden at print time instead.
 *   - `text-primary` becomes `text-rr-primary`. HQ's own `--color-primary` is
 *     the Spidey red, so the unported class would silently paint every résumé.
 */

/** The section ids on a page, in one flow. */
const flow = (page) => [...(page?.main ?? []), ...(page?.sidebar ?? [])];

const Name = ({ className = '' }) => (
  <F path="basics.name" ph="Your Name" className={`text-[1.9em] font-semibold leading-rr-tight ${className}`} as="div" />
);
const Headline = ({ className = '' }) => (
  <Opt><F path="basics.headline" ph="What you do" className={`text-[1.05em] ${className}`} as="div" /></Opt>
);

/** Shared page frame: margins, vertical rhythm, and the section flow. */
function Body({ page, children, className = '', sectionProps = {} }) {
  return (
    <div className={`flex flex-col gap-gy px-mx py-my ${className}`}>
      {children}
      {flow(page).map((id) => <Section key={id} id={id} {...sectionProps} />)}
    </div>
  );
}

// ---- onyx: ruled header bar, plain accent headings --------------------------

function Onyx({ page, isFirstPage }) {
  return (
    <Body page={page} sectionProps={{ headingClass: 'text-[1.15em] mb-[3pt]' }}>
      {isFirstPage && (
        <header className="flex items-center gap-[10pt] border-b border-rr-primary pb-[8pt]">
          <Picture />
          <div className="flex-1 space-y-[3pt]">
            <Name />
            <Headline />
            <ContactRow className="text-[0.9em]" />
          </div>
        </header>
      )}
    </Body>
  );
}

// ---- rhyhorn: the plainest — small underlined headings ----------------------

function Rhyhorn({ page, isFirstPage }) {
  return (
    <Body page={page} sectionProps={{ headingClass: 'text-[1em] uppercase tracking-[0.08em] border-b pb-[1pt] mb-[3pt]' }}>
      {isFirstPage && (
        <header className="flex items-center gap-[10pt]">
          <Picture />
          <div className="space-y-[2pt]">
            <Name className="text-[1.7em]" />
            <Headline />
            <ContactRow className="text-[0.88em]" separator="|" />
          </div>
        </header>
      )}
    </Body>
  );
}

// ---- kakuna: centred, minimal ------------------------------------------------

function Kakuna({ page, isFirstPage }) {
  return (
    <Body
      page={page}
      sectionProps={{ headingClass: 'text-center text-[1.05em] uppercase tracking-[0.12em] border-b border-rr-primary pb-[2pt] mb-[4pt]' }}
    >
      {isFirstPage && (
        <header className="flex flex-col items-center gap-[4pt] text-center">
          <Picture />
          <Name />
          <Headline />
          <ContactRow className="justify-center text-[0.88em]" />
        </header>
      )}
    </Body>
  );
}

// ---- bronzor: headings in a left gutter --------------------------------------

function Bronzor({ page, isFirstPage }) {
  return (
    <Body
      page={page}
      sectionProps={{
        gutter: true,
        className: 'border-t pt-[5pt]',
        headingClass: 'text-[0.95em] uppercase tracking-[0.08em]',
      }}
    >
      {isFirstPage && (
        <header className="flex flex-col items-center gap-[4pt] pb-[4pt] text-center">
          <Picture />
          <Name />
          <Headline />
          <ContactRow className="justify-center text-[0.88em]" />
        </header>
      )}
    </Body>
  );
}

// ---- nosepass: Europass-style banner + gutter --------------------------------
//
// Upstream renders a fixed /assets/europass.png bar here. That's someone else's
// trademark in a bundled asset, so this uses a typographic banner instead —
// same structural idea (a standing header on every page), nothing borrowed.

function Nosepass({ page, isFirstPage }) {
  const { doc } = useDoc();
  return (
    <div className="flex flex-col">
      <div className="flex items-baseline justify-between border-b-2 border-rr-primary px-mx py-[6pt] text-[0.8em] uppercase tracking-[0.14em]">
        <span className="font-semibold text-rr-primary">Curriculum Vitae</span>
        <span className="opacity-70">{doc.basics.name}</span>
      </div>
      <Body
        page={page}
        sectionProps={{ gutter: true, headingClass: 'text-[0.95em] font-medium text-rr-primary' }}
      >
        {isFirstPage && (
          <header className="grid grid-cols-[1fr_3fr] gap-x-gx">
            <div className="text-[0.9em] font-medium text-rr-primary">Personal details</div>
            <div className="flex items-start gap-[10pt]">
              <Picture />
              <div className="space-y-[2pt]">
                <Name className="text-[1.5em]" />
                <Headline />
                <ContactRow className="text-[0.88em]" />
              </div>
            </div>
          </header>
        )}
      </Body>
    </div>
  );
}

const TEMPLATES = { onyx: Onyx, rhyhorn: Rhyhorn, kakuna: Kakuna, bronzor: Bronzor, nosepass: Nosepass };

export const getTemplate = (id) => TEMPLATES[id] ?? TEMPLATES[DEFAULT_TEMPLATE];

/**
 * The whole document: one <Page> per entry in metadata.layout.pages.
 *
 * Pagination is MANUAL, like upstream — you assign sections to pages. That is
 * what makes two-column templates possible at all (a sidebar cannot auto-flow),
 * and the overflow warning in Page.jsx covers the case upstream leaves silent.
 */
export function ResumeDocument() {
  const { doc } = useDoc();
  const Template = getTemplate(doc.metadata.template);
  return (
    <>
      {doc.metadata.layout.pages.map((page, i) => (
        <Page key={i} index={i}>
          <Template page={page} isFirstPage={i === 0} />
        </Page>
      ))}
    </>
  );
}
