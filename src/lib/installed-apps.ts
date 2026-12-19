import * as React from "react";

import { useQuery } from "@tanstack/react-query";

export interface InstalledApp {
  bundleId: string;
  name: string;
  path: string;
}

export const INSTALLED_APPS_QUERY_KEY = ["installed-apps"] as const;

export function useInstalledApps() {
  return useQuery({
    queryKey: INSTALLED_APPS_QUERY_KEY,
    queryFn: () => window.blocklist.ipc.invoke<InstalledApp[]>("blocklist:listApps"),
    staleTime: 5 * 60_000,
  });
}

/**
 * Where an app lives, for its icon. Rules store bundle ids lowercased while
 * macOS reports them mixed case, so the lookup is case-insensitive.
 */
export function useAppPath(): (bundleId: string) => string | null {
  const { data } = useInstalledApps();

  const paths = React.useMemo(
    () => new Map((data ?? []).map((app) => [app.bundleId.toLowerCase(), app.path])),
    [data],
  );

  return React.useCallback(
    (bundleId: string) => paths.get(bundleId.toLowerCase()) ?? null,
    [paths],
  );
}
