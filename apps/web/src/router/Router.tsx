import { createContext, useContext, useSyncExternalStore, type AnchorHTMLAttributes, type MouseEvent, type ReactNode } from "react";
import { keepApps } from "@sandtable/model";
import { shouldHandleClick, type HistoryRouter, type LocationSnapshot, type NavigateOptions } from "./history.ts";
import { isWithin } from "./match.ts";

const RouterContext = createContext<HistoryRouter | null>(null);

export function RouterProvider({ router, children }: { router: HistoryRouter; children: ReactNode }) {
  return <RouterContext value={router}>{children}</RouterContext>;
}

function useRouter(): HistoryRouter {
  const router = useContext(RouterContext);
  if (!router) throw new Error("No RouterProvider above this component");
  return router;
}

export function useLocation(): LocationSnapshot {
  const router = useRouter();
  return useSyncExternalStore(router.subscribe, router.getSnapshot);
}

export function useNavigate(): (to: string, options?: NavigateOptions) => void {
  return useRouter().navigate;
}

export interface LinkProps extends Omit<AnchorHTMLAttributes<HTMLAnchorElement>, "href"> {
  to: string;
  /** Marks the link as the current page when the location is at or below `to`. */
  matchPrefix?: boolean | undefined;
}

/**
 * A real anchor, so it opens in a new tab normally, that navigates in place on a plain click. Its
 * address keeps the app filter, as navigating does.
 */
export function Link({ to, matchPrefix = false, onClick, ...rest }: LinkProps) {
  const router = useRouter();
  const location = useLocation();
  const current = matchPrefix ? isWithin(to, location.pathname) : location.pathname === to;
  return (
    <a
      href={keepApps(to, location.search)}
      aria-current={current ? "page" : undefined}
      onClick={(event: MouseEvent<HTMLAnchorElement>) => {
        onClick?.(event);
        if (shouldHandleClick(event, event.currentTarget, window.location.origin)) {
          event.preventDefault();
          router.navigate(to);
        }
      }}
      {...rest}
    />
  );
}
