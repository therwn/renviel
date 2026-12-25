// The composer's `@file` mention for a picked workspace path. The backend
// (`main::mention_tokens`) reads a mention up to the next whitespace, so a
// name with spaces ("docs/Design Doc.md") is quoted — `@"docs/Design Doc.md"`
// — or only "@docs/Design" would reach it and the file would never resolve.
export function mentionToken(path: string): string {
  return /\s/.test(path) && !path.includes('"') ? `@"${path}"` : `@${path}`;
}
