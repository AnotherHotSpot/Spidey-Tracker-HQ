import * as React from "react"

import { cn } from "@/lib/utils"

// Ember field textarea — same look as Input (legacy.css `.field textarea`):
// panel-solid fill, 5px corners, 13px sans, ember focus ring. Keeps shadcn's
// field-sizing-content (grows with content) but drops the stock min-h-16 so a
// short notes box stays compact like the old one.
function Textarea({
  className,
  ...props
}) {
  return (
    <textarea
      data-slot="textarea"
      className={cn(
        "field-sizing-content w-full rounded-[5px] border border-input bg-panel-solid px-[10px] py-2 font-sans text-[13px] text-foreground outline-none transition-[color,box-shadow] placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/20 disabled:cursor-not-allowed disabled:opacity-50 aria-invalid:border-destructive aria-invalid:ring-destructive/20",
        className
      )}
      {...props} />
  );
}

export { Textarea }
