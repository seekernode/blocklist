import { Button, Callout } from "@/ui/components";

import { useBlocklist } from "../lib/blocklist";
import { settingCommands, useCommand } from "../lib/commands";

/** Anything stopping blocking from working, most serious first. */
export function BlockingAlerts() {
  const { data } = useBlocklist();
  const setSystemProxy = useCommand();

  if (!data) return null;
  const proxyLeftOn = !data.enabled && data.systemProxyEnabled;
  if (!data.proxyError && !data.automationError && !proxyLeftOn) return null;

  return (
    <div className="flex flex-col gap-2">
      {data.proxyError ? (
        <Callout color="red" role="alert">
          {data.proxyError}
        </Callout>
      ) : null}
      {data.automationError ? (
        <Callout color="orange" role="alert">
          {data.automationError}
        </Callout>
      ) : null}
      {proxyLeftOn ? (
        <Callout
          color="yellow"
          actions={
            <Button
              size="small"
              disabled={setSystemProxy.isPending}
              onClick={() =>
                setSystemProxy.mutate(
                  settingCommands.change({ type: "setSystemProxy", enabled: false }),
                )
              }
            >
              Turn off
            </Button>
          }
        >
          Blocking is off, but your browser traffic is still routed through Block List&rsquo;s
          local proxy.
        </Callout>
      ) : null}
    </div>
  );
}
