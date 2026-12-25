// A fork's pull request: its branch folder gets none of
// the person's `.worktreeinclude` files and runs no setup action by itself;
// one notice names what was skipped and offers "Run anyway".
import { tt } from "../i18n";
import { oneLine } from "./one-line";

/** The notice's text: the setup command and the `.worktreeinclude` lines that
 *  were skipped, "" when nothing was. */
export function forkSkipped(cmd: string | null | undefined, files: readonly string[]): string {
  const parts: string[] = [];
  if (cmd?.trim()) parts.push(tt("pri.forkSkipped.cmd", { cmd: oneLine(cmd, 160) }));
  if (files.length) {
    const shown = files.slice(0, 6).map((f) => oneLine(f, 60)).join(", ");
    const more = files.length > 6 ? ` ${tt("pri.forkSkipped.more", { n: files.length - 6 })}` : "";
    parts.push(tt("pri.forkSkipped.files", { files: shown + more }));
  }
  return parts.join(" ");
}
