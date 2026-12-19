import { Outlet, useNavigate } from "@tanstack/react-router";
import * as React from "react";
import { SplitView, Status } from "@/ui/components";
import { useTheme, useConnection, useEnvironment } from "@/ui/hooks";

import { BlockListsSidebar } from "../components/block-lists-sidebar";

export function RootView() {
  useTheme();

  // IPC connection and environment
  const connectionQuery = useConnection();
  const environmentQuery = useEnvironment();

  // The menu bar's "Open Breaks…" asks the window to show a screen.
  const navigate = useNavigate();
  React.useEffect(() => {
    const go = (value: unknown) => {
      const to = typeof value === "object" && value !== null && "to" in value ? value.to : null;
      if (to === "/breaks") void navigate({ to });
    };
    const ipc = window.blocklist.ipc;
    const offEvent = ipc.on("app:navigate", (_event, value) => go(value));
    const offNotification = ipc.onNotification("app:navigate", (params) =>
      go(Array.isArray(params) ? params[0] : params),
    );
    return () => {
      offEvent();
      offNotification();
    };
  }, [navigate]);

  // Cleanup IPC connection on unmount
  React.useEffect(() => {
    return () => {
      console.log("[RootView] cleanup - disconnecting IPC client");
      window.blocklist?.ipc?.disconnect();
    };
  }, []);

  return (
    <div className="h-full relative [&:not(:has([data-toolbar]))_.drag-region]:z-50">
      {/* Draggable top bar - fallback for when no toolbar is present */}
      <div className="drag-region fixed top-0 left-0 right-0 h-13" />
      <SplitView
        className="h-full"
        storageKey="block-list"
        sidebar={<BlockListsSidebar />}
        sidebarSize={{ default: 220, min: 190, max: 320 }}
      >
        <Outlet />
      </SplitView>

      <div className="flex flex-col items-end gap-1 mt-2 fixed bottom-12 right-2">
        {import.meta.env.DEV ? (
          <>
            {connectionQuery.error ? <Status variant="error">Backend disconnected</Status> : null}
            {environmentQuery.data ? null : <Status variant="error">Dev Server not found</Status>}
          </>
        ) : null}
      </div>
    </div>
  );
}
