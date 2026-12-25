// Licence texts for packages that ship none of their own. MIT and the BSD
// licences ask a binary to carry the copyright line and the text, and their
// "standard text" has no copyright line in it, so these are kept here, copied
// from each project's own repository (scripts/licenses/).
// `scripts/notices.ts` stops the build for a package that needs an entry.

/** package name -> its file in scripts/licenses/ */
export const UPSTREAM_LICENSES: Record<string, string> = {
  // github.com/madsmtm/objc2: LICENSE-MIT.txt, and the LICENSE.txt it carried
  // until 0.5 for the code it was forked from. The versions in use have only a
  // LICENSE.md that points at the MIT licence
  block2: "objc2.txt",
  objc2: "objc2.txt",
  "objc2-encode": "objc2.txt",
  "objc2-foundation": "objc2.txt",
  // github.com/wravery/webview2-rs: LICENSE
  "webview2-com": "webview2-rs.txt",
  "webview2-com-macros": "webview2-rs.txt",
  "webview2-com-sys": "webview2-rs.txt",
  // github.com/dropbox/rust-alloc-no-stdlib: LICENSE
  "alloc-stdlib": "rust-alloc-no-stdlib.txt",
};

/** Whether a licence expression leaves only licences whose copyright line has
 *  to be reproduced: "MIT" and "MIT OR BSD-3-Clause" do, "MIT OR Apache-2.0"
 *  can be taken under Apache-2.0, whose text is the same for everyone. */
export function needsOwnText(license: string): boolean {
  return license.split(/\s+OR\s+|\//i).every((l) => /\b(MIT|BSD|ISC)\b/i.test(l));
}
