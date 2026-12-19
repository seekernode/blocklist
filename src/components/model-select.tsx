import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectTrigger,
  SelectValue,
} from "@/ui/components";

import {
  modelKey,
  modelOptionGroups,
  parseModelKey,
  useAIProviderAction,
  useAIProviders,
  type ModelUse,
  type SetModelArgs,
} from "../lib/ai-providers";

/**
 * Picks the model one part of the app uses, as a Settings row. The Assistant's
 * composer has its own compact picker (`composer-model-menu.tsx`) writing the
 * same setting, so switching in the chat also changes the default.
 */
export function ModelSelect({
  use,
  id,
  disabled = false,
}: {
  use: ModelUse;
  id?: string;
  disabled?: boolean;
}) {
  const { data } = useAIProviders();
  const setModel = useAIProviderAction<SetModelArgs>("ai:setModel");

  return (
    <Select
      value={data ? modelKey(data[use]) : undefined}
      onValueChange={(key) => setModel.mutate({ use, ...parseModelKey(key) })}
      disabled={disabled || !data || setModel.isPending}
    >
      <SelectTrigger id={id}>
        <SelectValue placeholder="Choose a model" />
      </SelectTrigger>
      <SelectContent>
        {modelOptionGroups(data, use).map((group) => (
          <SelectGroup key={group.label}>
            <SelectLabel>{group.label}</SelectLabel>
            {group.options.map((option) => (
              <SelectItem key={option.key} value={option.key} sublabel={option.sublabel}>
                {option.label}
              </SelectItem>
            ))}
          </SelectGroup>
        ))}
      </SelectContent>
    </Select>
  );
}
