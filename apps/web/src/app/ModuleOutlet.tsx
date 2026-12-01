import { useEffect } from "react";
import type { WebContext } from "@sandtable/model";
import { Button } from "@sandtable/ui";
import { useQuery } from "../data/useQuery.ts";
import { useLocation, useNavigate } from "../router/Router.tsx";
import { ErrorBoundary } from "./ErrorBoundary.tsx";
import { findModule, homePath } from "./registry.ts";
import { ScreenError, ScreenLoading, ScreenNotFound } from "./ScreenStates.tsx";
import type { Screen, ShellModule } from "./screen.ts";
import type { Services } from "./services.ts";

interface OutletProps {
  services: Services;
  ctx: WebContext;
  modules: readonly ShellModule[];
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
  module: ShellModule;
  base: string;
  rest: string;
  search: string;
}

function ModuleScreen({ services, ctx, module, base, rest, search }: ModuleScreenProps) {
  // The screen component is cached like any other resource, so it loads once.
  const screen = useQuery<Screen>(services.cache, `shell/screens/${module.name}`, () => module.screen());
  useEffect(() => {
    document.title = `${module.nav.label} · Sandtable`;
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
      <ScreenError
        title={`${module.nav.label} could not be loaded`}
        message={screen.error instanceof Error ? screen.error.message : String(screen.error)}
        onRetry={screen.refetch}
      />
    );
  }
  return <ScreenLoading label={module.nav.label} />;
}

function NotFound({ pathname, home }: { pathname: string; home: string | null }) {
  const navigate = useNavigate();
  return <ScreenNotFound pathname={pathname} action={home ? <Button onClick={() => navigate(home)}>Go to the start</Button> : null} />;
}
