// shadcn's sidebar asks this to swap the docked sidebar for a phone drawer
// under 768 CSS px. Renviel is a desktop window (at least 900 pt wide): only
// Settings → Zoom makes it that narrow in CSS px (125 % of a 900–959 pt
// window), and the drawer then hid the sidebar and slid the headers under the
// traffic lights. So never a phone; a narrow window collapses the sidebar with ⌘B.
export function useIsMobile() {
  return false
}
