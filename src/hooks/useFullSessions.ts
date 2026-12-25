import { useEffect, useState } from "react";
import { api, type Session, type SessionSummary } from "../api";

/** The full sessions (transcripts included) behind a few list entries, read
 *  again when one of them changes. The list itself carries no transcripts
 *  (main::summary); the Compare view needs its 2–4 sides whole. */
export function useFullSessions(list: readonly SessionSummary[]): Session[] {
  const key = list.map((s) => `${s.id}:${s.updated_at}:${s.last_ts}:${s.message_count}`).join("|");
  const [full, setFull] = useState<Session[]>([]);
  useEffect(() => {
    let stale = false;
    void Promise.all(list.map((s) => api.getSession(s.id).catch(() => null))).then((got) => {
      if (!stale) setFull(got.filter((s): s is Session => !!s));
    });
    return () => {
      stale = true;
    };
    // the key says when the entries changed
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  return full;
}
