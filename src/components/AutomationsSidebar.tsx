import { CalendarClock, Loader2 } from "lucide-react";
import { useT } from "../i18n";
import type { AutomationsController } from "@/lib/use-automations";
import { SidebarMenuButton, SidebarMenuItem } from "@/components/ui/sidebar";
import { NAV_COUNT } from "@/lib/chrome";

/** The sidebar's row for scheduled tasks (the "automations" of lib/automations.ts;
 *  shown as "Scheduled tasks" since 2026-10-18): the inbox with the number of
 *  results nobody has looked at. It opens the scheduled tasks page
 *  (AutomationsPage, a page of the main area since 2026-11-13)
 *  and shows as selected while that page is on screen. It sits in the top nav
 *  above the accounts (Sidebar.tsx). No hover "+" (owner,
 *  2026-10-25): a row with a hover action (ui/sidebar's menu action) keeps
 *  32px free at its right even while not hovered, so its count sat left of the
 *  other rows'; a click on the row is the way in. */
export function AutomationsSidebarRow({
  ctl,
  open,
  onOpenInbox,
}: {
  ctl: AutomationsController;
  /** the page is on screen */
  open: boolean;
  onOpenInbox: () => void;
}) {
  const t = useT();
  const empty = ctl.state.automations.length === 0 && ctl.state.runs.length === 0;
  return (
    <SidebarMenuItem data-testid="automations-sidebar">
      <SidebarMenuButton
        isActive={open}
        aria-current={open ? "page" : undefined}
        onClick={onOpenInbox}
        title={empty ? t("auto.sidebar.hint") : ctl.unread > 0 ? t("auto.sidebar.inboxNew", { n: ctl.unread }) : t("auto.sidebar.inbox")}
      >
        <CalendarClock className="size-4 shrink-0 opacity-80" />
        <span className="min-w-0 flex-1 truncate text-body">{t("auto.title")}</span>
        {ctl.running > 0 && <Loader2 className="size-3! shrink-0 animate-spin text-muted-foreground" aria-hidden />}
        {ctl.unread > 0 && (
          <span className={NAV_COUNT} data-testid="automations-sidebar-unread">
            {ctl.unread}
          </span>
        )}
      </SidebarMenuButton>
    </SidebarMenuItem>
  );
}
