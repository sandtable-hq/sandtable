// The wallet feature's ServerModule: its routes, and the service that keeps its endpoint listening and
// follows the network for the accounts.

import { appFilterFor, handler, RouteError, type ServerModule } from "@sandtable/model";
import { walletOfApps } from "../shared/apps.ts";
import { walletRoutes, WALLET_FEATURE } from "../shared/routes.ts";
import { ApproveBodySchema, DappSettingsSchema, type WalletStatus } from "../shared/types.ts";
import { serveWallet, type ServeOptions } from "./serve.ts";
import { WalletError, WalletService, type WalletOptions } from "./wallet.ts";

export interface WalletModuleOptions extends WalletOptions {
  serve?: ServeOptions;
}

async function decided(run: () => WalletStatus): Promise<WalletStatus> {
  try {
    return run();
  } catch (error) {
    if (!(error instanceof WalletError)) throw error;
    if (error.kind === "not-found") throw new RouteError("not-found", error.message);
    throw new RouteError("invalid-request", error.message);
  }
}

export function createWalletModule(options: WalletModuleOptions = {}): ServerModule {
  let wallet: WalletService | null = null;

  function started(): WalletService {
    if (wallet === null) throw new RouteError("internal", "The wallet feature has not started.");
    return wallet;
  }

  return {
    name: WALLET_FEATURE,
    async init(ctx) {
      wallet = new WalletService(ctx, options);
    },
    routes: [
      handler(walletRoutes.status, undefined, async (request, ctx) => {
        // `app` (PLAN.md v6, phase A8): the apps' accounts and transactions; requests stay whole.
        const filter = await appFilterFor(ctx.network, request.query.app);
        const status = await started().walletStatus();
        return filter === null ? status : walletOfApps(status, filter);
      }),
      handler(walletRoutes.approve, ApproveBodySchema, ({ params, body }) => decided(() => started().approve(params.id, body))),
      handler(walletRoutes.reject, undefined, ({ params }) => decided(() => started().reject(params.id))),
      handler(walletRoutes.settings, DappSettingsSchema, ({ params, body }) => decided(() => started().settings(params.id, body))),
      handler(walletRoutes.disconnect, undefined, ({ params }) => decided(() => started().disconnectDapp(params.id))),
    ],
    services: [
      {
        name: "endpoint",
        async start(ctx, signal) {
          const service = started();
          await service.follow(signal);
          return serveWallet(ctx, service, signal, options.serve ?? {});
        },
      },
    ],
  };
}
