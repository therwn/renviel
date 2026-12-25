import * as React from "react"
import { GripVerticalIcon } from "lucide-react"
import * as ResizablePrimitive from "react-resizable-panels"

import { cn } from "@/lib/utils"
import { layoutStorage, panelIdsOf, percent } from "@/lib/panel-layout"

// react-resizable-panels 4 under the names (and the percent sizes) the app
// used with version 3. A group remembers its layout per set of panels shown
// (`autoSaveId` + the panels' ids, see lib/panel-layout.ts), the way v3's
// `autoSaveId` did; a layout v3 saved is read once and kept.

type GroupProps = Omit<
  React.ComponentProps<typeof ResizablePrimitive.Group>,
  "orientation" | "defaultLayout" | "onLayoutChanged" | "id"
> & {
  direction: "horizontal" | "vertical"
  /** where the group's layout is kept (localStorage), as v3's `autoSaveId` */
  autoSaveId: string
}

function ResizablePanelGroup({ className, direction, autoSaveId, children, ...props }: GroupProps) {
  // a new array on every render, the same ids most of the time: keyed by
  // their text so the storage (and the saved layout read) stays put
  const key = panelIdsOf(children, ResizablePanel).join(":")
  const panelIds = React.useMemo(() => (key ? key.split(":") : []), [key])
  const storage = React.useMemo(() => layoutStorage(autoSaveId, panelIds), [autoSaveId, panelIds])
  const { defaultLayout, onLayoutChanged } = ResizablePrimitive.useDefaultLayout({
    id: autoSaveId,
    panelIds,
    storage,
  })
  return (
    <ResizablePrimitive.Group
      data-slot="resizable-panel-group"
      data-orientation={direction}
      orientation={direction}
      defaultLayout={defaultLayout}
      onLayoutChanged={onLayoutChanged}
      className={className}
      {...props}
    >
      {children}
    </ResizablePrimitive.Group>
  )
}

type PanelProps = Omit<
  React.ComponentProps<typeof ResizablePrimitive.Panel>,
  "defaultSize" | "minSize" | "maxSize" | "id"
> & {
  /** names the panel in the group's saved layout; required, as the group
   *  keys its layout by the ids of the panels it shows */
  id: string
  /** percent of the group, as in v3 (v4 reads a bare number as pixels) */
  defaultSize?: number
  minSize?: number
  maxSize?: number
}

function ResizablePanel({ defaultSize, minSize, maxSize, style, ...props }: PanelProps) {
  // v4 wraps the children in a div that gets `className` and `style` and is
  // `overflow: auto` by default, so every panel could scroll as a whole (in a
  // small window the chat column, header and composer included). v3's panel
  // clipped its content: keep that; the panes inside scroll on their own.
  return (
    <ResizablePrimitive.Panel
      data-slot="resizable-panel"
      defaultSize={percent(defaultSize)}
      minSize={percent(minSize)}
      maxSize={percent(maxSize)}
      style={{ overflow: "hidden", ...style }}
      {...props}
    />
  )
}
ResizablePanel.displayName = "ResizablePanel"

function ResizableHandle({
  withHandle,
  className,
  ...props
}: React.ComponentProps<typeof ResizablePrimitive.Separator> & {
  withHandle?: boolean
}) {
  // v4's separator says its own orientation: "horizontal" between the
  // panels of a vertical group; `data-separator` is its state
  // (inactive / hover / active / focus / disabled)
  return (
    <ResizablePrimitive.Separator
      data-slot="resizable-handle"
      className={cn(
        "bg-border focus-visible:ring-ring relative flex w-px items-center justify-center after:absolute after:inset-y-0 after:left-1/2 after:w-1 after:-translate-x-1/2 focus-visible:ring-1 focus-visible:ring-offset-1 focus-visible:outline-hidden aria-[orientation=horizontal]:h-px aria-[orientation=horizontal]:w-full aria-[orientation=horizontal]:after:left-0 aria-[orientation=horizontal]:after:h-1 aria-[orientation=horizontal]:after:w-full aria-[orientation=horizontal]:after:translate-x-0 aria-[orientation=horizontal]:after:-translate-y-1/2 [&[aria-orientation=horizontal]>div]:rotate-90",
        className
      )}
      {...props}
    >
      {withHandle && (
        <div className="bg-border z-10 flex h-4 w-3 items-center justify-center rounded-xs border">
          <GripVerticalIcon className="size-2.5" />
        </div>
      )}
    </ResizablePrimitive.Separator>
  )
}

export { ResizablePanelGroup, ResizablePanel, ResizableHandle }
