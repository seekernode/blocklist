import * as React from "react";

import {
  Button,
  Callout,
  Dialog,
  Field,
  FieldContent,
  FieldDescription,
  FieldGroup,
  FieldLabel,
  Input,
  List,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Text,
} from "@/ui/components";

import {
  PROVIDER_PRESETS,
  listModels,
  testProvider,
  type AIProviderView,
  type ProviderDraft,
  type ProviderKind,
} from "../lib/ai-providers";
import { Dot } from "./status-dot";

interface ProviderDialogProps {
  /** `null` when adding a new provider. */
  provider: AIProviderView | null;
  /** What a new provider speaks; an existing one keeps its own. */
  kind: ProviderKind;
  canStoreKeys: boolean;
  onClose: () => void;
  onSave: (draft: ProviderDraft) => Promise<unknown>;
}

/**
 * Mounted only while open, so the stored provider is simply the initial state.
 * The key field starts blank when editing: leaving it blank keeps whatever is
 * already in the keychain, since the app never reads a stored key back out.
 */
const COPY: Record<
  ProviderKind,
  { add: string; edit: string; description: string; urlHint: string; urlPlaceholder: string; modelPlaceholder: string; namePlaceholder: string }
> = {
  chat: {
    add: "Add Chat Provider",
    edit: "Edit Chat Provider",
    description:
      "Any endpoint that speaks the OpenAI chat completions API, hosted or on this Mac. Answers the negotiator and the Assistant.",
    urlHint: "Up to the version segment. Block List appends /chat/completions.",
    urlPlaceholder: "http://localhost:11434/v1",
    modelPlaceholder: "llama3.1:8b",
    namePlaceholder: "Ollama",
  },
  decisions: {
    add: "Add Decision Provider",
    edit: "Edit Decision Provider",
    description:
      "A decision model like Jev, which answers typed questions with probabilities instead of writing a reply. Answers the AI check.",
    urlHint: "Up to the version segment. Block List appends /systemone.",
    urlPlaceholder: "https://api.typesafe.ai/v1",
    modelPlaceholder: "jev-latest",
    namePlaceholder: "TypeSafe (Jev)",
  },
};

export function ProviderDialog({
  provider,
  kind: newKind,
  canStoreKeys,
  onClose,
  onSave,
}: ProviderDialogProps) {
  const kind = provider?.kind ?? newKind;
  const copy = COPY[kind];
  const presets = PROVIDER_PRESETS[kind];
  const [name, setName] = React.useState(provider?.name ?? "");
  const [baseUrl, setBaseUrl] = React.useState(provider?.baseUrl ?? "");
  const [model, setModel] = React.useState(provider?.model ?? "");
  const [apiKey, setApiKey] = React.useState("");
  const [preset, setPreset] = React.useState("");
  const [testResult, setTestResult] = React.useState<{ ok: boolean; message: string } | null>(null);
  const [isTesting, setIsTesting] = React.useState(false);
  const [models, setModels] = React.useState<string[] | null>(null);
  const [modelsMessage, setModelsMessage] = React.useState<string | null>(null);
  const [isLoadingModels, setIsLoadingModels] = React.useState(false);

  const complete = name.trim().length > 0 && baseUrl.trim().length > 0 && model.trim().length > 0;

  const draft = (): ProviderDraft => ({
    id: provider?.id,
    name: name.trim(),
    kind,
    baseUrl: baseUrl.trim(),
    model: model.trim(),
    apiKey: apiKey.trim().length > 0 ? apiKey.trim() : undefined,
  });

  // The model box doubles as the filter, so a catalogue of hundreds stays usable.
  const modelMatches = (models ?? []).filter((entry) =>
    entry.toLowerCase().includes(model.trim().toLowerCase()),
  );

  const handleLoadModels = async () => {
    setIsLoadingModels(true);
    setModelsMessage(null);
    try {
      const result = await listModels(draft());
      setModels(result.models);
      setModelsMessage(result.message.length > 0 ? result.message : null);
    } catch (error) {
      setModels(null);
      setModelsMessage(error instanceof Error ? error.message : String(error));
    } finally {
      setIsLoadingModels(false);
    }
  };

  const handleTest = async () => {
    setIsTesting(true);
    setTestResult(null);
    try {
      setTestResult(await testProvider(draft()));
    } catch (error) {
      setTestResult({ ok: false, message: error instanceof Error ? error.message : String(error) });
    } finally {
      setIsTesting(false);
    }
  };

  return (
    <Dialog
      open
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
      title={provider ? copy.edit : copy.add}
      description={copy.description}
      size="large"
      confirmLabel="Save"
      confirmDisabled={!complete}
      onConfirm={async () => {
        await onSave(draft());
      }}
    >
      <div className="flex flex-col gap-5">
        <FieldGroup>
          {provider ? null : (
            <Field orientation="horizontal">
              <FieldContent>
                <FieldLabel htmlFor="provider-preset">Start from</FieldLabel>
                <FieldDescription>Fills in the fields below.</FieldDescription>
              </FieldContent>
              <Select
                value={preset}
                onValueChange={(label) => {
                  const chosen = presets.find((entry) => entry.label === label);
                  if (!chosen) return;
                  setPreset(label);
                  setName(chosen.label);
                  setBaseUrl(chosen.baseUrl);
                  setModel(chosen.model);
                  setModels(null);
                  setTestResult(null);
                }}
              >
                <SelectTrigger id="provider-preset">
                  <SelectValue placeholder="Choose a preset" />
                </SelectTrigger>
                <SelectContent>
                  {presets.map((entry) => (
                    <SelectItem key={entry.label} value={entry.label}>
                      {entry.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </Field>
          )}

          <Field label="Name" orientation="vertical">
            <Input
              autoFocus
              aria-label="Name"
              placeholder={copy.namePlaceholder}
              value={name}
              onChange={(event) => setName(event.target.value)}
            />
          </Field>

          <Field
            label="Base URL"
            description={copy.urlHint}
            orientation="vertical"
          >
            <Input
              aria-label="Base URL"
              placeholder={copy.urlPlaceholder}
              value={baseUrl}
              onChange={(event) => setBaseUrl(event.target.value)}
            />
          </Field>

          <Field
            label="Model"
            description={
              modelsMessage ??
              (models !== null
                ? `${modelMatches.length} of ${models.length} models — type to filter`
                : "Type a model name, or load the list from the endpoint.")
            }
            orientation="vertical"
          >
            <div className="flex flex-col gap-2">
              <div className="flex items-center gap-2">
                <Input
                  aria-label="Model"
                  className="min-w-0 flex-1"
                  placeholder={copy.modelPlaceholder}
                  value={model}
                  onChange={(event) => setModel(event.target.value)}
                />
                <Button
                  className="shrink-0"
                  disabled={baseUrl.trim().length === 0 || isLoadingModels}
                  onClick={handleLoadModels}
                >
                  {isLoadingModels ? "Loading…" : models ? "Reload" : "Load Models"}
                </Button>
              </div>

              {models !== null && modelMatches.length > 0 ? (
                <div className="max-h-40 overflow-y-auto rounded-lg border border-separator">
                  <List.Root items={modelMatches} getItemKey={(entry) => entry}>
                    {modelMatches.map((entry) => (
                      <List.Item key={entry} item={entry} onClick={() => setModel(entry)}>
                        <List.ItemContent>
                          <List.ItemTitle>{entry}</List.ItemTitle>
                        </List.ItemContent>
                      </List.Item>
                    ))}
                  </List.Root>
                </div>
              ) : null}
            </div>
          </Field>

          <Field
            label="API Key"
            description="Encrypted through the macOS keychain and never shown again."
            orientation="vertical"
          >
            <Input
              aria-label="API key"
              type="password"
              placeholder={
                provider?.hasKey ? "Stored — leave blank to keep it" : "Not needed for local models"
              }
              value={apiKey}
              onChange={(event) => setApiKey(event.target.value)}
            />
          </Field>
        </FieldGroup>

        {canStoreKeys ? null : (
          <Callout color="orange">
            This Mac can&rsquo;t store secrets right now, so a key won&rsquo;t be saved. Local
            models that need no key still work.
          </Callout>
        )}

        <div className="flex items-start gap-3">
          <Button className="shrink-0" disabled={!complete || isTesting} onClick={handleTest}>
            {isTesting ? "Testing…" : "Test Connection"}
          </Button>
          {testResult ? (
            <span role="status" className="flex min-w-0 items-start gap-2 pt-1.5">
              <Dot tone={testResult.ok ? "green" : "red"} className="mt-1" />
              <Text variant="small" color={testResult.ok ? "secondary" : "red"}>
                {testResult.message}
              </Text>
            </span>
          ) : null}
        </div>
      </div>
    </Dialog>
  );
}
