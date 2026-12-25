"use client";

import * as React from "react";
import * as DialogPrimitive from "@radix-ui/react-dialog";
import { XIcon } from "lucide-react";

import { cn } from "@/lib/utils";
import { tt } from "@/i18n";
import { closeFocus } from "@/lib/layers"

function Dialog({
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Root>) {
  return <DialogPrimitive.Root data-slot="dialog" {...props} />;
}

function DialogTrigger({
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Trigger>) {
  return <DialogPrimitive.Trigger data-slot="dialog-trigger" {...props} />;
}

function DialogPortal({
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Portal>) {
  return <DialogPrimitive.Portal data-slot="dialog-portal" {...props} />;
}

function DialogClose({
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Close>) {
  return <DialogPrimitive.Close data-slot="dialog-close" {...props} />;
}

const DialogOverlay = React.forwardRef<
  React.ElementRef<typeof DialogPrimitive.Overlay>,
  React.ComponentProps<typeof DialogPrimitive.Overlay>
>(({ className, ...props }, ref) => (
  <DialogPrimitive.Overlay
    ref={ref}
    data-slot="dialog-overlay"
    className={cn(
      "data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0 fixed inset-0 z-50 bg-black/50",
      className
    )}
    {...props}
  />
));
DialogOverlay.displayName = "DialogOverlay";

const DialogContent = React.forwardRef<
  React.ElementRef<typeof DialogPrimitive.Content>,
  React.ComponentProps<typeof DialogPrimitive.Content> & {
    showCloseButton?: boolean;
    overlayClassName?: string;
  }
>(({
  className,
  overlayClassName,
  children,
  showCloseButton = true,
  onPointerDownOutside,
  onInteractOutside,
  onCloseAutoFocus,
  ...props
}, ref) => {
  // a toast's own button (shown over an open dialog, lib/toasts.ts) is no
  // click outside: it must not close the dialog and drop what was typed
  const onToast = (e: { target: EventTarget | null; preventDefault(): void }) => {
    if (e.target instanceof Element && e.target.closest("[data-sonner-toaster]")) e.preventDefault();
  };
  return (
    <DialogPortal data-slot="dialog-portal">
      <DialogOverlay className={overlayClassName} />
      {/* Centred by `inset-0 m-auto h-fit` (what a native <dialog> does), never
          by top/left 50% and a -50% translate: a dialog's size is fractional
          more often than not (19.5px lines), and a translate by half of it put
          the text between device pixels, where WebKit draws it blurred (measured
          in a WKWebView, 2026-10-25). Layout offsets are snapped; translates
          aren't. The zoom-in only runs while the dialog opens. `content-start`:
          WebKit resolves `h-fit` with `inset-0` to the full height when a grid
          stretches its rows, so every dialog filled the window to its max
          height (measured in a WKWebView, 2026-10-26: 520px for 86px of
          content); with the rows packed it is its content's height. A dialog
          with a height of its own (Settings) takes `content-stretch`. */}
      <DialogPrimitive.Content
        ref={ref}
        data-slot="dialog-content"
        className={cn(
          "bg-background data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0 data-[state=closed]:zoom-out-95 data-[state=open]:zoom-in-95 fixed inset-0 m-auto h-fit z-50 grid content-start w-full grid-cols-[minmax(0,1fr)] max-w-[calc(100%-2rem)] max-h-[calc(100vh-2*var(--dialog-clear))] overflow-y-auto gap-4 rounded-2xl border p-6 shadow-lg duration-200 sm:max-w-lg [&_[data-slot=button]]:rounded-full",
          className
        )}
        onPointerDownOutside={(e) => {
          onToast(e);
          onPointerDownOutside?.(e);
        }}
        onInteractOutside={(e) => {
          onToast(e);
          onInteractOutside?.(e);
        }}
        onCloseAutoFocus={closeFocus(onCloseAutoFocus)}
        {...props}
      >
        {children}
        {/* the 16px X takes clicks over 24×24: an empty
            ::after 4px past each edge, so it looks the same */}
        {showCloseButton && (
          <DialogPrimitive.Close
            data-slot="dialog-close"
            className="ring-offset-background focus:ring-ring data-[state=open]:bg-accent data-[state=open]:text-muted-foreground absolute top-4 right-4 rounded-xs opacity-70 after:absolute after:-inset-1 after:content-[''] transition-opacity hover:opacity-100 focus:ring-2 focus:ring-offset-2 focus:outline-hidden disabled:pointer-events-none [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4"
          >
            <XIcon />
            {/* in the app's language (a screen reader said "Close" in the Turkish UI too) */}
            <span className="sr-only">{tt("dialog.close")}</span>
          </DialogPrimitive.Close>
        )}
      </DialogPrimitive.Content>
    </DialogPortal>
  );
});
DialogContent.displayName = "DialogContent";

function DialogHeader({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="dialog-header"
      className={cn("flex flex-col gap-2 text-center sm:text-left", className)}
      {...props}
    />
  );
}

/** The dialog's own buttons, in the cards' shape (AgentCard.tsx PILL: a pill,
 *  32px high, the label size; owner, 2026-12-22): the way on is a plain
 *  `Button`, Cancel `variant="secondary"`, anything quieter `ghost`. Set here,
 *  whatever size a button names, so every dialog's footer reads the same. */
const FOOTER_BUTTONS =
  "[&_[data-slot=button]]:h-8 [&_[data-slot=button]]:gap-1.5 [&_[data-slot=button]]:px-3.5 [&_[data-slot=button]]:text-label [&_[data-slot=button]_svg:not([class*='size-'])]:size-3.5";

function DialogFooter({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="dialog-footer"
      className={cn(
        "flex flex-col-reverse gap-2 sm:flex-row sm:justify-end",
        FOOTER_BUTTONS,
        className
      )}
      {...props}
    />
  );
}

const DialogTitle = React.forwardRef<
  React.ElementRef<typeof DialogPrimitive.Title>,
  React.ComponentProps<typeof DialogPrimitive.Title>
>(({ className, ...props }, ref) => (
  <DialogPrimitive.Title
    ref={ref}
    data-slot="dialog-title"
    className={cn("text-title leading-none font-semibold", className)}
    {...props}
  />
));
DialogTitle.displayName = "DialogTitle";

const DialogDescription = React.forwardRef<
  React.ElementRef<typeof DialogPrimitive.Description>,
  React.ComponentProps<typeof DialogPrimitive.Description>
>(({ className, ...props }, ref) => (
  <DialogPrimitive.Description
    ref={ref}
    data-slot="dialog-description"
    className={cn("text-muted-foreground text-body", className)}
    {...props}
  />
));
DialogDescription.displayName = "DialogDescription";

export {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogOverlay,
  DialogPortal,
  DialogTitle,
  DialogTrigger,
};
