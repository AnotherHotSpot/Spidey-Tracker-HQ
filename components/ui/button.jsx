'use client';

import * as React from "react"
import { cva } from "class-variance-authority";
import { Slot } from "radix-ui"

import { cn } from "@/lib/utils"

// Carrying HQ's Spidey Tracker design, not shadcn's stock look.
//
// The plates come straight off the site's button sprites, and the actual skin
// (stepped 2-step bit-border corners, ink ring, plate gradients) lives in
// app/tracker.css against [data-slot=button] + [data-variant=…] — clip-path
// pseudo-elements can't be said in utilities. The cva keeps layout, sizing,
// and disabled/invalid states only:
//
//   default     <- the yellow CTA plate  (GET TICKETS)
//   secondary   <- the white plate       (WATCH TRAILER / YES)
//   ghost       <- charcoal-navy plate, cyan text (CLOSE)
//   destructive <- the red pin plate
//   outline     <- navy plate, cyan ring
const buttonVariants = cva(
  "inline-flex shrink-0 cursor-pointer items-center justify-center gap-2 font-mono whitespace-nowrap transition-[filter,background,transform] duration-[120ms] outline-none disabled:cursor-default disabled:opacity-50 disabled:pointer-events-none aria-invalid:text-destructive [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
  {
    variants: {
      variant: {
        default: "",
        secondary: "",
        ghost: "",
        destructive: "",
        outline: "",
        link: "text-primary underline-offset-4 hover:underline",
      },
      size: {
        default: "px-[14px] py-2",
        sm: "px-[10px] py-[5px] text-xs",
        lg: "h-10 rounded-lg px-6",
        icon: "size-9",
        "icon-sm": "size-8",
      },
    },
    defaultVariants: {
      variant: "default",
      size: "default",
    },
  }
)

function Button({
  className,
  variant = "default",
  size = "default",
  asChild = false,
  ...props
}) {
  const Comp = asChild ? Slot.Root : "button"

  return (
    <Comp
      data-slot="button"
      data-variant={variant}
      data-size={size}
      className={cn(buttonVariants({ variant, size, className }))}
      {...props} />
  );
}

export { Button, buttonVariants }
