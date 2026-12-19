import * as React from "react";

import { ChevronDown, Cloud, Laptop, Settings2, Sparkles } from "lucide-react";
import {
  Button,
  CustomDropdownMenu,
  CustomDropdownMenuContent,
  CustomDropdownMenuItem,
  CustomDropdownMenuLabel,
  CustomDropdownMenuRadioGroup,
  CustomDropdownMenuRadioItem,
  CustomDropdownMenuSeparator,
  CustomDropdownMenuTrigger,
  Text,
} from "@/ui/components";

import {
  modelKey,
  modelOptionGroups,
  openModelSettings,
  parseModelKey,
  useAIProviderAction,
  useAIProviders,
  type ModelOption,
  type ModelUse,
  type SetModelArgs,
} from "../lib/ai-providers";

function ModelGlyph({ option, className }: { option: ModelOption; className?: string }) {
  const Icon = option.origin === "local" ? Laptop : option.origin === "remote" ? Cloud : Sparkles;
  return <Icon aria-hidden className={className} />;
}

/**
 * The model picker in a chat composer, in the manner of Claude and ChatGPT: a
 * quiet button naming the model, opening a menu of every model grouped by
 * provider with a line on what each is good for, and a way to the settings
 * where providers are managed. Writes the same setting as Settings → AI.
 */
export function ComposerModelMenu({ use, disabled = false }: { use: ModelUse; disabled?: boolean }) {
  const { data } = useAIProviders();
  const setModel = useAIProviderAction<SetModelArgs>("ai:setModel");

  const groups = modelOptionGroups(data, use);
  const value = data ? modelKey(data[use]) : "";
  const current = groups.flatMap((group) => group.options).find((option) => option.key === value);

  return (
    <CustomDropdownMenu>
      <CustomDropdownMenuTrigger asChild>
        <Button
          type="button"
          variant="transparent"
          size="small"
          className="gap-1.5 px-2 text-secondary"
          disabled={disabled || !data || setModel.isPending}
          aria-label={current ? `Model: ${current.label}` : "Choose model"}
        >
          {current ? <ModelGlyph option={current} className="size-3.5 shrink-0" /> : null}
          <span className="max-w-40 truncate">{current?.short ?? current?.label ?? "Model"}</span>
          <ChevronDown aria-hidden className="size-3 shrink-0 text-tertiary" />
        </Button>
      </CustomDropdownMenuTrigger>
      <CustomDropdownMenuContent align="start" className="min-w-64">
        {groups.map((group, index) => (
          <React.Fragment key={group.label}>
            {index > 0 ? <CustomDropdownMenuSeparator /> : null}
            <CustomDropdownMenuLabel>{group.label}</CustomDropdownMenuLabel>
            <CustomDropdownMenuRadioGroup
              value={value}
              onValueChange={(key) => setModel.mutate({ use, ...parseModelKey(key) })}
            >
              {group.options.map((option) => (
                <CustomDropdownMenuRadioItem
                  key={option.key}
                  value={option.key}
                  className="gap-2.5"
                >
                  <ModelGlyph option={option} className="size-4 shrink-0 text-secondary" />
                  <span className="flex min-w-0 flex-col">
                    <Text truncate>{option.label}</Text>
                    {option.sublabel ? (
                      <Text variant="small" color="tertiary" truncate>
                        {option.sublabel}
                      </Text>
                    ) : null}
                  </span>
                </CustomDropdownMenuRadioItem>
              ))}
            </CustomDropdownMenuRadioGroup>
          </React.Fragment>
        ))}
        <CustomDropdownMenuSeparator />
        <CustomDropdownMenuItem className="gap-2.5" onSelect={() => openModelSettings()}>
          <Settings2 aria-hidden className="size-4 shrink-0 text-secondary" />
          Manage Models…
        </CustomDropdownMenuItem>
      </CustomDropdownMenuContent>
    </CustomDropdownMenu>
  );
}
