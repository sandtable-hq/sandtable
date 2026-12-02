// The wallet under the app filter (PLAN.md v6, phase A8): accounts by app, and what the selected
// apps keep of the accounts and transactions. Pure, so the screen and the `wallet --app` route agree.

import type { AppFilter } from "@sandtable/model";
import type { WalletAccount, WalletStatus, WalletTransaction } from "./types.ts";

// The app an account belongs to: the app whose spec declares its user, or whose validator it is on.
export function appOfAccount(account: Pick<WalletAccount, "user" | "unit">, filter: Pick<AppFilter, "appOfUser">): string | null {
  return filter.appOfUser(account.user, account.unit);
}

// The accounts grouped by app, in the network's order of apps, then those of no app; under the app
// filter, only the selected apps'. Within a group, as the wallet lists them.
export function accountsByApp(accounts: readonly WalletAccount[], filter: Pick<AppFilter, "apps" | "appOfUser" | "showsUser">): WalletAccount[] {
  const rank = (account: WalletAccount): number => {
    const app = appOfAccount(account, filter);
    const index = filter.apps.findIndex((item) => item.id === app);
    return index === -1 ? filter.apps.length : index;
  };
  return accounts
    .filter((account) => filter.showsUser(account.user, account.unit))
    .map((account, index) => ({ account, index }))
    .sort((a, b) => rank(a.account) - rank(b.account) || a.index - b.index)
    .map(({ account }) => account);
}

// Under the app filter, the transactions of the selected apps' accounts, and those that act as one
// of their parties.
export function transactionsOfApps(transactions: readonly WalletTransaction[], filter: Pick<AppFilter, "showsUser" | "showsParty">): WalletTransaction[] {
  return transactions.filter(
    (tx) => filter.showsUser(tx.account.user, tx.account.unit) || tx.actAs.some((party) => filter.showsParty(party, [tx.account.unit])),
  );
}

// The status `wallet --app` answers: the selected apps' accounts and transactions. What waits for
// the person's approval and the connected dApps are kept whole, so a filter never hides a request.
export function walletOfApps(status: WalletStatus, filter: Pick<AppFilter, "apps" | "appOfUser" | "showsUser" | "showsParty">): WalletStatus {
  return { ...status, accounts: accountsByApp(status.accounts, filter), transactions: transactionsOfApps(status.transactions, filter) };
}
