import { tt } from "../i18n";

/** What a yes / no question's yes button does (`confirmDialog`, ConfirmHost):
 *  it names the action, since "Cancel / Continue" under "Discard them?" left
 *  open which one discards. */
export const CONFIRM_YES = [
  "allow",
  "run",
  "switch",
  "delete",
  "deleteOthers",
  "remove",
  "clear",
  "overwrite",
  "discard",
  "discardEdits",
  "move",
  "send",
  "resolve",
  "reopen",
  "signOut",
  "import",
  "reset",
  "undo",
] as const;
export type ConfirmYes = (typeof CONFIRM_YES)[number];

export const confirmYes = (yes: ConfirmYes | undefined): string => tt(yes ? `dialog.yes.${yes}` : "dialog.confirm");

/** The button that says no: Cancel, except where that word could be read as
 *  cancelling the edits, and where no still does the rest. */
export const confirmNo = (yes: ConfirmYes | undefined): string =>
  tt(yes === "discardEdits" ? "dialog.no.discardEdits" : yes === "import" ? "dialog.no.import" : "dialog.cancel");
