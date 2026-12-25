// Renviel's own slash commands in the composer (Chat.tsx `builtins`). One list
// for the menu and for Settings → Shortcuts: a saved prompt named like one of
// them is hidden by it in the / menu (Renviel's command wins the name), so
// Settings refuses such a name instead of saving a prompt no one can reach.
// src/slash-commands.test.ts reads Chat.tsx's list, so a new command can't be
// left out of this one.

export const BUILTIN_COMMANDS = [
  "undo",
  "compact",
  "notes",
  "second",
  "switch",
  "btw",
  "compare",
  "goal",
  "fork",
  "rewind",
  "rename",
] as const;

/** a saved prompt's name a built-in command takes (any case: /Undo next to
 *  /undo reads as the same command) */
export const isBuiltinCommand = (name: string): boolean =>
  (BUILTIN_COMMANDS as readonly string[]).includes(name.trim().toLowerCase());
