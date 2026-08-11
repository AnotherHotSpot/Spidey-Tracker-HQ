import * as React from "react"

import { cn } from "@/lib/utils"

// Carrying HQ's Spidey Tracker panel, not shadcn's stock card.
//
// The whole skin — navy fill, stepped bit-border corners, ink ring — lives in
// app/tracker.css against [data-slot=card] (the clip-path pseudo-element
// recipe can't be said in utilities). The JSX keeps only box padding.
//
// Note `gap-6`/`py-6` are gone: the panel is a plain padded box (16px 18px)
// whose children flow normally. shadcn's flex-column-with-gap would have
// re-spaced the inside of every panel in the app.
function Card({
  className,
  ...props
}) {
  return (
    <div
      data-slot="card"
      className={cn('px-[18px] py-4 text-card-foreground', className)}
      {...props} />
  );
}

/**
 * The tracker panel heading — the old .panel-title: videotext pixel type,
 * uppercase, tracker cyan, letter-spaced, and a flex row so a count badge or
 * a → can sit beside it. Lives here rather than in CSS because every panel in
 * HQ uses it.
 */
function CardTitleEmber({
  className,
  ...props
}) {
  return (
    <h2
      data-slot="card-title-ember"
      className={cn(
        'm-0 mb-3 flex items-center gap-2 font-mono text-[15px] uppercase tracking-[1px] text-ember-gold',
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
