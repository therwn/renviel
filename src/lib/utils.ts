import { clsx, type ClassValue } from "clsx"
import { extendTailwindMerge } from "tailwind-merge"

// the type scale's names (styles.css --text-*): tailwind-merge has
// to know they are sizes, or `text-label` reads as a colour and a later
// `text-warn` drops it
const twMerge = extendTailwindMerge({
  extend: { theme: { text: ["caption", "label", "body", "title", "display"] } },
})

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs))
}
