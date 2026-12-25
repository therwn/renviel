import { useEffect, useRef, useState } from "react";
import { registerConfirmHost, type ConfirmRequest } from "@/api";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { confirmNo, confirmYes } from "@/lib/confirm-words";
import { Z_CONFIRM } from "@/lib/layers";
import { useEarlyKeyGuard } from "@/lib/early-keys";

/** The app's yes / no question (`confirmDialog`): a dialog in Renviel's look
 *  instead of the system's alert, one question at a time in the order asked.
 *  Mounted once per window (main.tsx); Esc, a click outside or Cancel answer
 *  no, the button that says yes names what it does (`yes`,
 *  lib/confirm-words.ts), and it starts focused like the system alert's default button —
 *  except for a question an agent raised (`fromAgent`: a new host in the
 *  agent's browser), where Cancel does and a key pressed right as it opens
 *  answers nothing, so typing in the message box can't say yes. */
export function ConfirmHost() {
  const [queue, setQueue] = useState<ConfirmRequest[]>([]);
  const ok = useRef<HTMLButtonElement>(null);
  const no = useRef<HTMLButtonElement>(null);
  useEffect(
    () =>
      registerConfirmHost((req) => {
        // a question that became moot (its agent's turn ended) leaves the
        // screen, or the queue, answered no
        req.signal?.addEventListener("abort", () => {
          setQueue((q) => q.filter((r) => r !== req));
          req.resolve(false);
        });
        if (req.signal?.aborted) return req.resolve(false);
        setQueue((q) => [...q, req]);
      }),
    []
  );
  const cur = queue[0];
  const guard = useEarlyKeyGuard(cur?.fromAgent ? cur : null);
  const answer = (yes: boolean) => {
    if (!cur) return;
    cur.resolve(yes);
    setQueue((q) => q.slice(1));
  };
  return (
    <Dialog open={!!cur} onOpenChange={(open) => !open && answer(false)}>
      {cur && (
        <DialogContent
          showCloseButton={false}
          className={`${Z_CONFIRM} gap-4 p-5 sm:max-w-md`}
          overlayClassName={Z_CONFIRM}
          {...(cur.fromAgent ? guard : {})}
          onOpenAutoFocus={(e) => {
            e.preventDefault();
            (cur.fromAgent ? no : ok).current?.focus();
          }}
        >
          <DialogHeader>
            <DialogTitle className="text-title leading-snug">{cur.title}</DialogTitle>
            <DialogDescription className="max-h-[50vh] overflow-y-auto whitespace-pre-wrap break-words text-body leading-relaxed">
              {cur.message}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button ref={no} variant="secondary" size="sm" onClick={() => answer(false)}>
              {confirmNo(cur.yes)}
            </Button>
            <Button ref={ok} size="sm" onClick={() => answer(true)}>
              {confirmYes(cur.yes)}
            </Button>
          </DialogFooter>
        </DialogContent>
      )}
    </Dialog>
  );
}
