// Feature switches.
//
// ACCOUNTS_ENABLED: the Renviel account (sign-in, Settings →
// Renviel account). It was
// suspended on 2026-09-24 and came back on 2026-09-30 as an OPTIONAL account.
// Since the app went open source (2026-10-26) it unlocks nothing in the app:
// there is no guest mode, and the sign-in screen opens only from the profile
// menu or Settings → Renviel account. Signing in needs the Terms and the Privacy
// Policy ticked (LoginScreen; the worker refuses a sign-in without a consent
// version). Off = no sign-in and no Account page, as during the suspension.
export const ACCOUNTS_ENABLED = true;

// GOAL_LOOP_ENABLED: the goal loop ("keep going until the check passes", lib/goal-loop.ts).
// A loop turns one request into up to a few turns of the account's CLI, so anything
// that prices a CLI's headless use per turn (a provider re-pricing `claude -p`, say)
// reaches loops first. It is off per session until a person turns it on (the
// composer's chip or /goal) and bounded (max turns, token budget); this switch
// takes it away altogether: false = no chip, no /goal, no bar, nothing is ever armed.
export const GOAL_LOOP_ENABLED = true;
