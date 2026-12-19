import {
  Callout,
  Field,
  FieldContent,
  FieldDescription,
  FieldGroup,
  FieldLabel,
  FieldSet,
  NumberInput,
  Switch,
} from "@/ui/components";

import { useBlocklist } from "../../lib/blocklist";
import { settingCommands, useCommand } from "../../lib/commands";

export function BlockingPane() {
  const { data } = useBlocklist();
  const setSystemProxyEnabled = useCommand();
  const setHeadsUp = useCommand();
  const headsUp = data?.policy.headsUpMinutes ?? 5;

  return (
    <>
      <FieldSet>
        <FieldGroup>
          <Field orientation="horizontal">
            <FieldContent>
              <FieldLabel htmlFor="system-proxy">Also block Firefox and other apps</FieldLabel>
              <FieldDescription>
                Routes traffic through a local proxy as well. Asks for your Mac password, and
                blocked https:// sites show a browser error rather than your screen.
              </FieldDescription>
            </FieldContent>
            <Switch
              id="system-proxy"
              checked={data?.systemProxyEnabled ?? false}
              disabled={setSystemProxyEnabled.isPending || data?.proxyError != null}
              onCheckedChange={(enabled) =>
                setSystemProxyEnabled.mutate(
                  settingCommands.change({ type: "setSystemProxy", enabled }),
                )
              }
            />
          </Field>

          <Field orientation="horizontal">
            <FieldContent>
              <FieldLabel htmlFor="heads-up">Heads-up before a scheduled block</FieldLabel>
              <FieldDescription>
                A small reminder before a list&apos;s schedule starts blocking, so you can wrap up.
                Up to 60 minutes; 0 turns it off.
              </FieldDescription>
            </FieldContent>
            <NumberInput
              id="heads-up"
              className="w-32"
              unit="min"
              min={0}
              max={60}
              value={headsUp}
              onValueChange={(minutes) =>
                setHeadsUp.mutate(
                  settingCommands.change({ type: "setHeadsUpMinutes", minutes: minutes ?? 0 }),
                )
              }
            />
          </Field>
        </FieldGroup>
      </FieldSet>

      <Callout color="secondary">
        Blocking watches Safari and Chromium browsers through macOS Automation, so it only applies
        while Block List is open. macOS asks for permission the first time it controls each browser.
        Firefox cannot be watched this way — use the option above to cover it.
      </Callout>
    </>
  );
}
