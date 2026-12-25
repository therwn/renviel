import type { ChatMsg, Provider } from "../api";

/** The provider that wrote a message: its own, else the id of a provider this
 *  build no longer has (`provider_id`, a removed provider's transcript), which
 *  keeps counting under that provider and is named by its id. */
export const msgProvider = (m: Pick<ChatMsg, "provider" | "provider_id">): Provider | null =>
  m.provider ?? ((m.provider_id ?? null) as Provider | null);
