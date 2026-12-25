"use client"

import {
  CircleAlertIcon,
  CircleCheckIcon,
  InfoIcon,
  Loader2Icon,
  TriangleAlertIcon,
} from "lucide-react"
import { useEffect, useRef, useState } from "react"
import { composerLift } from "@/lib/toasts"
import { useTheme } from "@/lib/theme"
import { Toaster as Sonner, type ToasterProps } from "sonner"

/**
 * A card is as wide as what it says, so the cards stacked behind the front
 * one (sonner gives them its height and, here, styles.css hides their
 * content) stuck out of the stack as wider empty cards. Each list carries its
 * front card's width (`--rv-front-w`), which a collapsed back card takes.
 */
function followFrontWidth(section: HTMLElement) {
  for (const list of section.querySelectorAll<HTMLElement>("[data-sonner-toaster]")) {
    const front = list.querySelector<HTMLElement>('[data-sonner-toast][data-front="true"]')
    const w = front ? `${front.offsetWidth}px` : ""
    if (list.style.getPropertyValue("--rv-front-w") !== w) list.style.setProperty("--rv-front-w", w)
  }
}

// Toasts in the app's own card look (owner, 2026-10-27: sonner's rich colours —
// a red fill, a red stroke, red text — read as a system alert): a neutral card,
// a colour only on an error's icon, the action a pill like the cards' buttons.
// `unstyled` drops sonner's own look; its stacking and motion stay. The look
// is `.rv-toast*` in styles.css.
// `lift`: px from the bottom (lib/toasts.ts toasterLift); without one the cards
// stay over the message box, or the Changes panel's foot, while one is in their corner (composerLift)
const Toaster = ({ lift, ...props }: ToasterProps & { lift?: number }) => {
  const { resolved } = useTheme()
  const ref = useRef<HTMLElement>(null)
  const [over, setOver] = useState<number>()
  const bottom = lift ?? over

  useEffect(() => {
    const section = ref.current
    if (!section) return
    // the message boxes and the Changes panel's foot on screen, followed while a card is (one grows with its text)
    const seen = new Set<Element>()
    const boxes = new ResizeObserver(() => measure())
    const measure = () => {
      const list = section.querySelector("[data-sonner-toaster]")
      if (!list) {
        boxes.disconnect()
        return seen.clear()
      }
      const found = [...document.querySelectorAll(".chat-composer, [data-changes-git]")]
      for (const el of found) {
        if (seen.has(el)) continue
        seen.add(el)
        boxes.observe(el)
      }
      setOver(composerLift(found.map((el) => el.getBoundingClientRect()), list.getBoundingClientRect(), window.innerHeight))
    }
    const sync = () => {
      followFrontWidth(section)
      measure()
    }
    // a card arriving or leaving, another card coming to the front
    const mo = new MutationObserver(sync)
    mo.observe(section, { childList: true, subtree: true, attributeFilter: ["data-front"] })
    sync()
    window.addEventListener("resize", measure)
    return () => {
      mo.disconnect()
      boxes.disconnect()
      window.removeEventListener("resize", measure)
    }
  }, [])

  return (
    <Sonner
      ref={ref}
      theme={resolved as ToasterProps["theme"]}
      className="toaster group"
      gap={8}
      // the top is used only while a modal dialog is open (lib/toasts.ts):
      // close to the window's edge, in the room the dialog leaves above it
      offset={{ top: 8, bottom }}
      mobileOffset={{ top: 8, bottom }}
      icons={{
        success: <CircleCheckIcon className="size-4" />,
        info: <InfoIcon className="size-4" />,
        warning: <TriangleAlertIcon className="size-4" />,
        error: <CircleAlertIcon className="size-4" />,
        loading: <Loader2Icon className="size-4 animate-spin" />,
      }}
      toastOptions={{
        unstyled: true,
        classNames: {
          toast: "rv-toast",
          icon: "rv-toast-icon",
          content: "rv-toast-content",
          title: "rv-toast-title",
          description: "rv-toast-desc",
          actionButton: "rv-toast-action",
          cancelButton: "rv-toast-cancel",
          closeButton: "rv-toast-close",
        },
      }}
      {...props}
    />
  )
}

export { Toaster }
