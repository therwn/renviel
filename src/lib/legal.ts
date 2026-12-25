/** The date of the Terms + Privacy Notice a sign-in consents to. The app sends
 *  it with every sign-in and the worker keeps it with the account; the worker
 *  refuses anything older than its own (the site's LEGAL_VERSION; the
 *  site's tests keep the two equal). Bump both when
 *  those texts change in a way that needs a fresh consent. */
export const LEGAL_VERSION = "2026-09-30";
