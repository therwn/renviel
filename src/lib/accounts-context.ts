// The accounts a transcript is drawn among, for rows that name the account
// they were written by (the switch divider) without a prop of their own. Its
// own module: lib/account-name.ts stays free of React, so the runners and
// their tests (which mock react) can use it.
import { createContext } from "react";
import type { Named } from "./account-name";

export const AccountsContext = createContext<readonly Named[]>([]);
