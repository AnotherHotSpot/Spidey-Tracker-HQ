import * as React from "react"

import { cn } from "@/lib/utils"

// Carrying HQ's ember panel, not shadcn's stock card.
//
// The old .panel is a lit surface, and `bg-card` cannot express it: a vertical
// GRADIENT, a 3px backdrop blur, and an inset ember highlight along the top edge
// that makes it read as catching light from the hearth glow behind it. Ported
// verbatim from legacy.css:272-281 so the conversion swaps mechanism, not looks.
//
// Note `gap-6`/`py-6` are gone: .panel is a plain padded box (16px 18px) whose
// children flow normally. shadcn's flex-column-with-gap would have re-spaced the
// inside of every panel in the app.
function Card({
  className,
  ...props
}) {
  return (
    <div
      data-slot="card"
      className={cn(
        'rounded-xl border border-border px-[18px] py-4 text-card-foreground backdrop-blur-[3px]',
        'bg-[linear-gradient(180deg,rgba(40,20,14,0.86),rgba(28,13,10,0.82))]',
        'shadow-[0_12px_32px_rgba(0,0,0,0.45),inset_0_1px_0_rgba(255,140,66,0.08)]',
        className
      )}
      {...props} />
  );
}

/**
 * The ember panel heading — the old .panel-title: mono, uppercase, ember,
 * letter-spaced, and a flex row so a count badge or a → can sit beside it.
 * Lives here rather than in CSS because every panel in HQ uses it.
 */
function CardTitleEmber({
  className,
  ...props
}) {
  return (
    <h2
      data-slot="card-title-ember"
      className={cn(
        'm-0 mb-3 flex items-center gap-2 font-mono text-xs uppercase tracking-[1.5px] text-ember',
        className
      )}
      {...props} />
  );
}

function CardHeader({
  className,
  ...props
}) {
  return (
    <div
      data-slot="card-header"
      className={cn(
        "@container/card-header grid auto-rows-min grid-rows-[auto_auto] items-start gap-2 px-6 has-data-[slot=card-action]:grid-cols-[1fr_auto] [.border-b]:pb-6",
        className
      )}
      {...props} />
  );
}

function CardTitle({
  className,
  ...props
}) {
  return (
    <div
      data-slot="card-title"
      className={cn("leading-none font-semibold", className)}
      {...props} />
  );
}

function CardDescription({
  className,
  ...props
}) {
  return (
    <div
      data-slot="card-description"
      className={cn("text-sm text-muted-foreground", className)}
      {...props} />
  );
}

function CardAction({
  className,
  ...props
}) {
  return (
    <div
      data-slot="card-action"
      className={cn(
        "col-start-2 row-span-2 row-start-1 self-start justify-self-end",
        className
      )}
      {...props} />
  );
}

function CardContent({
  className,
  ...props
}) {
  return (<div data-slot="card-content" className={cn("px-6", className)} {...props} />);
}

function CardFooter({
  className,
  ...props
}) {
  return (
    <div
      data-slot="card-footer"
      className={cn("flex items-center px-6 [.border-t]:pt-6", className)}
      {...props} />
  );
}

export {
  CardTitleEmber,
  Card,
  CardHeader,
  CardFooter,
  CardTitle,
  CardAction,
  CardDescription,
  CardContent,
}
