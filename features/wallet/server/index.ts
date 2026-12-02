// What the daemon loads: the wallet feature's ServerModule, as the default export.

import { createWalletModule } from "./module.ts";

export { createWalletModule, type WalletModuleOptions } from "./module.ts";
export { WalletService, WalletError, type Caller, type EventSink, type TicketAnswer, type WalletOptions } from "./wallet.ts";
export { createEndpoint, isLoopbackOrigin, type WalletEndpoint } from "./endpoint.ts";
export { WALLET_FILE } from "./port.ts";

export default createWalletModule();
