import { ExternalLink } from "lucide-react";
import { api } from "@/api";
import { useT } from "@/i18n";
import { docsUrl, faqUrl, type DocPageId, type FaqId } from "@/lib/links";
import { HIT_24 } from "@/lib/chrome";
import { cn } from "@/lib/utils";

/** "Details ↗" after a rule stated in one line: opens the site's FAQ answer
 *  that explains it (`faqUrl`), or a docs page (`page`, `docsUrl`), in the
 *  system browser. */
export function FaqLink({ id, page, label, className }: { id?: FaqId; page?: DocPageId; label?: string; className?: string }) {
  const t = useT();
  const url = page ? docsUrl(page) : id ? faqUrl(id) : null;
  return (
    <button
      type="button"
      onClick={() => void (url && api.openUrl(url).catch(() => {}))}
      className={cn(
        HIT_24,
        "inline-flex items-center gap-1 rounded font-medium text-muted-foreground underline-offset-2 transition-colors hover:text-foreground hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
        className
      )}
    >
      {label ?? t("faq.details")}
      <ExternalLink className="size-3 shrink-0" aria-hidden />
    </button>
  );
}
