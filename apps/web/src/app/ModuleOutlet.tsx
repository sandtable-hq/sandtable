import { useEffect } from "react";
import { Button, Callout } from "@canton-workbench/ui";
import { useQuery } from "../data/useQuery.ts";
import { useLocation, useNavigate } from "../router/Router.tsx";
import type { Screen, WebContext, WebModule } from "../provisional-contracts.ts";
import { ErrorBoundary } from "./ErrorBoundary.tsx";
import { findModule, homePath } from "./registry.ts";
import type { Services } from "./services.ts";

interface OutletProps {
  services: Services;
  ctx: WebContext;
  modules: readonly WebModule[];
}

/** Renders the screen of the module that owns the current path, loading it the first time. */
export function ModuleOutlet({ services, ctx, modules }: OutletProps) {
  const location = useLocation();
  const navigate = useNavigate();
  const home = homePath(modules);
  const atRoot = location.pathname === "/";

  useEffect(() => {
    if (atRoot && home) navigate(home, { replace: true });
  }, [atRoot, home, navigate]);

  if (atRoot) return null;
  const match = findModule(modules, location.pathname);
  if (!match) return <NotFound pathname={location.pathname} home={home} />;
  return (
    <ModuleScreen key={match.module.name} services={services} ctx={ctx} module={match.module} base={match.base} rest={match.rest} search={location.search} />
  );
}

interface ModuleScreenProps {
  services: Services;
  ctx: WebContext;
  module: WebModule;
  base: string;
  rest: string;
  search: string;
}

function ModuleScreen({ services, ctx, module, base, rest, search }: ModuleScreenProps) {
  // The screen component is cached like any other resource, so it loads once.
  const screen = useQuery<Screen>(services.cache, `shell/screens/${module.name}`, () => module.screen());
  useEffect(() => {
    document.title = `${module.nav.label} · Canton Workbench`;
  }, [module.nav.label]);

  if (screen.data) {
    const Loaded = screen.data;
    return (
      <ErrorBoundary label={module.nav.label}>
        <Loaded ctx={ctx} route={{ base, rest, search }} />
      </ErrorBoundary>
    );
  }
  if (screen.status === "error") {
    return (
      <Callout tone="danger" title={`${module.nav.label} could not be loaded`} role="alert" glyph="cross">
        <p>{screen.error instanceof Error ? screen.error.message : String(screen.error)}</p>
        <Button size="sm" onClick={screen.refetch}>
          Try again
        </Button>
      </Callout>
    );
  }
  return <p role="status">Loading {module.nav.label}…</p>;
}

function NotFound({ pathname, home }: { pathname: string; home: string | null }) {
  const navigate = useNavigate();
  return (
    <Callout tone="neutral" title="Nothing here" glyph="ring">
      <p>
        No screen owns <code>{pathname}</code>.
      </p>
      {home ? (
        <Button size="sm" onClick={() => navigate(home)}>
          Go to the start
        </Button>
      ) : null}
    </Callout>
  );
}
