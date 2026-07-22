import * as React from "react"
import { cva } from "class-variance-authority";
import { Slot } from "radix-ui"

import { cn } from "@/lib/utils"

// Carrying HQ's ember badge (legacy.css .badge / .badge-warn / .badge-ok /
// .badge-muted).
//
// Differences from stock that matter: HQ's badge is MONO and squared-off
// (5px radius, not a pill), and its variants are tinted-translucent with a
// matching border rather than solid fills. `warn` and `ok` are the two that
// carry meaning in the UI — "3 attendance to confirm", and armed-vs-off on
// Jarvis Settings — so they keep their exact amber and green.
const badgeVariants = cva(
  "inline-flex w-fit shrink-0 items-center justify-center gap-1 overflow-hidden rounded-[5px] border border-transparent px-3 py-1.5 font-mono text-xs whitespace-nowrap transition-[color,box-shadow] focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 [&>svg]:pointer-events-none [&>svg]:size-3",
  {
    variants: {
      variant: {
        // .badge-warn — the amber "needs your attention" chip
        default: "border-[#7a5320] bg-[rgba(242,166,60,0.12)] text-ember-warn",
        // .badge-ok — the green "armed" chip (Jarvis Settings capabilities)
        ok: "border-[#2f5f36] bg-[rgba(76,175,80,0.14)] text-[#7fd08a]",
        // .badge-muted
        muted: "border-white/8 bg-white/5 text-muted-foreground",
        secondary: "bg-secondary text-secondary-foreground",
        destructive: "border-destructive bg-destructive/10 text-destructive",
        outline: "border-border text-foreground",
      },
    },
    defaultVariants: {
      variant: "default",
    },
  }
)

function Badge({
  className,
  variant = "default",
  asChild = false,
  ...props
}) {
  const Comp = asChild ? Slot.Root : "span"

  return (
    <Comp
      data-slot="badge"
      data-variant={variant}
      className={cn(badgeVariants({ variant }), className)}
      {...props} />
  );
}

export { Badge, badgeVariants }
