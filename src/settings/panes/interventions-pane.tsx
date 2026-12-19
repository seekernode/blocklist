import { useState } from "react";

import {
  Callout,
  Field,
  FieldContent,
  FieldDescription,
  FieldGroup,
  FieldLabel,
  FieldSet,
  NumberInput,
  Textarea,
} from "@/ui/components";

import { ModeField } from "../../components/mode-field";
import { useBlocklist, type ListLimits } from "../../lib/blocklist";
import { settingCommands, useCommand } from "../../lib/commands";

export function InterventionsPane() {
  const { data } = useBlocklist();
  const updatePolicy = useCommand();
  const [draftRules, setDraftRules] = useState<string | null>(null);

  const policy = data?.policy;
  const houseRules = draftRules ?? policy?.houseRules ?? "";

  const setDefault = (key: keyof ListLimits) => (value: number | null) => {
    if (value === null) return;
    updatePolicy.mutate(settingCommands.change({ type: "setDefaultLimit", key, value }));
  };

  const commitHouseRules = () => {
    if (!policy || houseRules === policy.houseRules) return;
    updatePolicy.mutate(settingCommands.change({ type: "setHouseRules", text: houseRules }));
  };

  return (
    <>
      <Callout color="secondary">
        These are the defaults for every list. Any list can override them under Options → Limits for
        this list.
      </Callout>

      <FieldSet>
        <FieldGroup>
          <Field orientation="horizontal">
            <FieldContent>
              <FieldLabel htmlFor="max-minutes">Longest single pass</FieldLabel>
              <FieldDescription>
                A hard ceiling the negotiator can never exceed. Set 0 for no ceiling, which lets it
                grant hours when a task genuinely needs them.
              </FieldDescription>
            </FieldContent>
            <NumberInput
              id="max-minutes"
              className="w-32"
              unit="min"
              min={0}
              max={1440}
              value={policy?.maxMinutesPerPass ?? null}
              onValueChange={setDefault("maxMinutesPerPass")}
            />
          </Field>
          <Field orientation="horizontal">
            <FieldContent>
              <FieldLabel htmlFor="max-passes">Passes per site or app per day</FieldLabel>
              <FieldDescription>0 for unlimited.</FieldDescription>
            </FieldContent>
            <NumberInput
              id="max-passes"
              className="w-32"
              min={0}
              max={50}
              value={policy?.maxPassesPerSitePerDay ?? null}
              onValueChange={setDefault("maxPassesPerDay")}
            />
          </Field>
          <Field orientation="horizontal">
            <FieldContent>
              <FieldLabel htmlFor="daily-total">Minutes per day, per list</FieldLabel>
              <FieldDescription>
                Each list gets its own budget of this many minutes. 0 for no budget. A budget also
                caps a long pass.
              </FieldDescription>
            </FieldContent>
            <NumberInput
              id="daily-total"
              className="w-32"
              unit="min"
              min={0}
              max={1440}
              value={policy?.dailyTotalMinutes ?? null}
              onValueChange={setDefault("dailyMinutes")}
            />
          </Field>
          <Field orientation="horizontal">
            <FieldContent>
              <FieldLabel htmlFor="reason-minutes">Pass earned by a written reason</FieldLabel>
              <FieldDescription>
                Also used when the negotiator can&rsquo;t be reached.
              </FieldDescription>
            </FieldContent>
            <NumberInput
              id="reason-minutes"
              className="w-32"
              unit="min"
              min={1}
              max={240}
              value={policy?.reasonPassMinutes ?? null}
              onValueChange={setDefault("reasonPassMinutes")}
            />
          </Field>
          <Field orientation="horizontal">
            <FieldContent>
              <FieldLabel htmlFor="breathe">Pause before you can ask</FieldLabel>
              <FieldDescription>Most of the urge passes in this window.</FieldDescription>
            </FieldContent>
            <NumberInput
              id="breathe"
              className="w-32"
              unit="s"
              min={0}
              max={300}
              value={policy?.breatheSeconds ?? null}
              onValueChange={setDefault("breatheSeconds")}
            />
          </Field>
          <Field orientation="horizontal">
            <FieldContent>
              <FieldLabel htmlFor="min-reason">Shortest reason accepted</FieldLabel>
            </FieldContent>
            <NumberInput
              id="min-reason"
              className="w-32"
              unit="ch"
              min={0}
              max={500}
              value={policy?.minReasonLength ?? null}
              onValueChange={setDefault("minReasonLength")}
            />
          </Field>
        </FieldGroup>
      </FieldSet>

      <FieldSet>
        <FieldGroup>
          <Field orientation="vertical">
            <FieldContent>
              <FieldLabel htmlFor="house-rules">House rules</FieldLabel>
              <FieldDescription>
                Written by you, now, for the version of you that will argue later. The negotiator is
                told to hold you to it.
              </FieldDescription>
            </FieldContent>
            <Textarea
              id="house-rules"
              placeholder="Work research is fine. Boredom is not. Never after 10pm."
              value={houseRules}
              onChange={(event) => setDraftRules(event.target.value)}
              onBlur={commitHouseRules}
            />
          </Field>
          <ModeField
            id="default-mode"
            label="Default for new lists"
            value={policy?.defaultMode ?? "block"}
            onValueChange={(mode) =>
              updatePolicy.mutate(settingCommands.change({ type: "setDefaultMode", mode }))
            }
          />
        </FieldGroup>
      </FieldSet>
    </>
  );
}
