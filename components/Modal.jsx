'use client';

// Modal — now a thin ember-styled wrapper over shadcn's Dialog (Radix).
//
// The PROP API is unchanged on purpose ({ title, onClose, children, footer,
// wide }), so none of its five callers — Calendar, Classes, People, Resume,
// Groups — had to change. What changed underneath is worth having:
//
//   • focus is trapped and restored on close (the hand-rolled one did neither)
//   • Escape and backdrop-click are Radix's, not a window keydown listener that
//     had to be added and removed by hand
//   • aria-modal/labelling comes from the primitive rather than being asserted
//
// The look is deliberately pinned to the old .modal rules (legacy.css:622-644):
// panel-solid surface, 1px ember border, 10px radius, the same double
// shadow including the ember bloom, and the mono/letter-spaced title.
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
} from '@/components/ui/dialog';
import { cn } from '@/lib/utils';

export default function Modal({ title, onClose, children, footer, wide }) {
  return (
    <Dialog open onOpenChange={(next) => { if (!next) onClose(); }}>
      <DialogContent
        showCloseButton
        // The lock screen lies outside this window too: a click in it is no wish to
        // close the form behind it, half filled in.
        onInteractOutside={(e) => { if (e.target.closest?.('.lockscreen')) e.preventDefault(); }}
        // Radix warns when a dialog has no description; these are forms whose
        // title says everything, so opt out rather than invent filler text.
        aria-describedby={undefined}
        className={cn(
          'gap-0 rounded-[10px] border border-border bg-panel-solid p-0',
          // Never taller than the window, and the BODY is what scrolls — the
          // header/footer stay pinned. Without this a long form (Add person)
          // just grew past the viewport with no way to reach the Save button.
          'max-h-[calc(100dvh-2rem)] grid-rows-[auto_minmax(0,1fr)_auto]',
          // the old shadow: depth + the ember bloom that makes it feel lit
          'shadow-[0_24px_70px_rgba(0,0,0,0.6),0_0_40px_rgba(226,64,31,0.12)]',
          wide ? 'sm:max-w-[620px]' : 'sm:max-w-[460px]'
        )}
      >
        <DialogHeader className="flex-row items-center justify-between space-y-0 border-b border-border-soft px-[18px] py-[14px]">
          <DialogTitle className="font-mono text-[15px] tracking-[0.5px] text-foreground">
            {title}
          </DialogTitle>
        </DialogHeader>

        {/* min-h-0 is load-bearing: a grid item's automatic minimum size is its
            content, so without it the body just grows past its 1fr row and
            spills out of the panel instead of scrolling. */}
        <div className="min-h-0 overflow-y-auto overscroll-contain px-[18px] py-4">{children}</div>

        {footer && (
          <DialogFooter className="border-t border-border-soft px-[18px] py-3 sm:justify-start">
            {footer}
          </DialogFooter>
        )}
      </DialogContent>
    </Dialog>
  );
}
