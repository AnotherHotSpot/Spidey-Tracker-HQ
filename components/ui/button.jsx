'use client';

import * as React from "react"
import { cva } from "class-variance-authority";
import { Slot } from "radix-ui"

import { cn } from "@/lib/utils"

// Carrying HQ's ember design, not shadcn's stock look.
//
// shadcn components are vendored precisely so they can hold your design system,
// and HQ's buttons are not stock: the primary is a left-to-right ember GRADIENT
// that lifts and blooms on hover, which `bg-primary` cannot express. These
// variants are ported from the old .btn rules (legacy.css Buttons section) so
// the conversion is a swap of mechanism, not of appearance:
//
//   default     <- .btn.btn-primary   gradient accent-2 -> accent, glow, lifts
//   secondary   <- .btn (base)        panel-2 surface, ember border
//   ghost       <- .btn.btn-ghost     transparent
//   destructive <- .btn.btn-danger    transparent + red border/text, NOT filled
//
// Sizes match too: default 8px/14px at 13px, sm 5px/10px at 12px.
const buttonVariants = cva(
  "inline-flex shrink-0 cursor-pointer items-center justify-center gap-2 rounded-lg font-sans text-[13px] whitespace-nowrap transition-[filter,background,box-shadow,transform] duration-[120ms] outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:cursor-default disabled:opacity-50 disabled:pointer-events-none aria-invalid:border-destructive [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
  {
    variants: {
      variant: {
        // .btn-primary — the gradient IS the brand; hover lifts and blooms.
        default:
          "border border-transparent bg-[linear-gradient(90deg,var(--accent-2),var(--accent))] font-semibold text-white shadow-[0_3px_14px_rgba(226,64,31,0.4)] hover:-translate-y-px hover:shadow-[0_4px_20px_rgba(255,106,58,0.55)] active:translate-y-0",
        // .btn — the workhorse surface.
        secondary:
          "border border-border bg-panel-2 text-foreground hover:brightness-[1.15] active:translate-y-px",
        // .btn-ghost
        ghost:
          "border border-border bg-transparent text-foreground hover:brightness-[1.15] active:translate-y-px",
        // .btn-danger — outline, not a filled destructive block.
        destructive:
          "border border-[#6e241f] bg-transparent text-destructive hover:brightness-[1.15] active:translate-y-px",
        outline:
          "border border-border bg-background hover:bg-accent hover:text-accent-foreground",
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
