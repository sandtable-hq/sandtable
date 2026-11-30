import "@canton-workbench/ui/theme.css";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./app/App.tsx";
import { loadModules } from "./app/modules.ts";
import { NoToken } from "./app/NoToken.tsx";
import { createServices } from "./app/services.ts";
import type { FetchLike } from "./data/http.ts";
import { acquireToken, sessionTokenStore } from "./data/token.ts";
import { createHistoryRouter } from "./router/history.ts";

function sessionStorageOrNull(): Storage | null {
  try {
    return window.sessionStorage;
  } catch {
    return null;
  }
}

async function start(): Promise<void> {
  const element = document.getElementById("root");
  if (!element) throw new Error("index.html has no #root element");
  const root = createRoot(element);

  const tokens = sessionTokenStore(sessionStorageOrNull());
  let token = acquireToken(window.location, tokens, (url) => window.history.replaceState(window.history.state, "", url));
  let fetchImpl: FetchLike = (input, init) => window.fetch(input, init);

  if (__WB_MOCK__) {
    // Development without a daemon. Vite drops this branch from production builds.
    // The mock accepts the token this tab holds, so a #token=… fragment is read and stripped as with a daemon.
    const { createMockDaemon, MOCK_TOKEN } = await import("./mock/daemon.ts");
    if (token === null) {
      token = MOCK_TOKEN;
      tokens.set(MOCK_TOKEN);
    }
    fetchImpl = createMockDaemon({ token }).fetch;
  }

  if (token === null) {
    root.render(
      <StrictMode>
        <NoToken />
      </StrictMode>,
    );
    return;
  }

  const services = createServices({
    baseUrl: "",
    fetch: fetchImpl,
    token: tokens,
    router: createHistoryRouter(window),
  });
  root.render(
    <StrictMode>
      <App services={services} modules={loadModules()} mock={__WB_MOCK__} />
    </StrictMode>,
  );
}

void start();
