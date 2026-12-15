import type { ShellAccountState } from "../../../../shared/shellContract";
import { createContext, useContext } from "solid-js";

import type { CloudAccountHost } from "./host";

export interface AccountContextValue {
    host: CloudAccountHost;
    /** the account as Cloud last said, its rows reconciled by id */
    state: ShellAccountState;
    /** takes the state an answer brought */
    apply: (next: ShellAccountState) => void;
    reload: () => Promise<void>;
    /** the session signed out or the account went: the menu closes */
    onSignedOut: () => void;
}

export const AccountContext = createContext<AccountContextValue>();

export function useAccount(): AccountContextValue {
    const value = useContext(AccountContext);
    if (!value) throw new Error("An Account section is drawn outside the Account menu.");
    return value;
}
