import * as React from "react"

import { cn } from "@/lib/utils"

// Carrying HQ's ember field input (legacy.css `.field input` / `.field-inline`).
//
// The legacy look was padding-driven (no fixed height), 13px sans on the opaque
// panel-solid fill, 5px corners, and an ember focus = accent border + a 2px ring
// at 0.2 (`box-shadow: 0 0 0 2px rgba(255,106,58,.2)`), which is exactly
// ring-2 ring-ring/20 (ring = --accent = #ff6a3a). Stock's h-9 / rounded-md /
// transparent / 3px-50% ring would have re-shaped every field in the app.
function Input({
  className,
  type,
  ...props
}) {
  return (
    <input
      type={type}
      data-slot="input"
      className={cn(
        "w-full min-w-0 rounded-[5px] border border-input bg-panel-solid px-[10px] py-2 font-sans text-[13px] text-foreground outline-none transition-[color,box-shadow] selection:bg-primary selection:text-primary-foreground file:inline-flex file:border-0 file:bg-transparent file:text-[13px] file:font-medium file:text-foreground placeholder:text-muted-foreground disabled:pointer-events-none disabled:cursor-not-allowed disabled:opacity-50",
        "focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/20",
        "aria-invalid:border-destructive aria-invalid:ring-destructive/20",
        className
      )}
      {...props} />
  );
}

export { Input }
