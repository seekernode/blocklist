import { useState } from "react";

import { Trash2 } from "lucide-react";
import {
  Badge,
  Button,
  Callout,
  Field,
  FieldContent,
  FieldDescription,
  FieldGroup,
  FieldLabel,
  FieldSet,
  FieldTitle,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Textarea,
} from "@/ui/components";

import { useMutation } from "@tanstack/react-query";

import { ModelSelect } from "../../components/model-select";
import { ProviderDialog } from "../../components/provider-dialog";
import {
  checkClaudeCode,
  CLAUDE_CODE_MODELS,
  CLAUDE_CODE_PROVIDER_ID,
  useAIProviderAction,
  useAIProviders,
  type AIProviderSettings,
  type AIProviderView,
  type ModelUse,
  type ProviderDraft,
  type ProviderKind,
} from "../../lib/ai-providers";
import { MAX_CUSTOM_INSTRUCTIONS, useBlocklist } from "../../lib/blocklist";
import { settingCommands, useCommand } from "../../lib/commands";

const USE_LABELS: Record<ModelUse, string> = {
  negotiator: "Negotiator",
  assistant: "Assistant",
};

/** The Select value for "no AI check"; provider ids are never empty. */
const AI_CHECK_OFF = "off";

/** Which parts of the app a provider is serving right now. */
function UsedBy({ ai, providerId }: { ai: AIProviderSettings | undefined; providerId: string }) {
  if (!ai) return null;
  const uses = (Object.keys(USE_LABELS) as ModelUse[]).filter(
    (use) => ai[use].providerId === providerId,
  );
  return (
    <>
      {uses.map((use) => (
        <Badge key={use} color="blue">
          {USE_LABELS[use]}
        </Badge>
      ))}
      {ai.aiCheck === providerId ? <Badge color="orange">AI check</Badge> : null}
    </>
  );
}

function ProviderRow({
  provider,
  ai,
  deleting,
  onEdit,
  onDelete,
}: {
  provider: AIProviderView;
  ai: AIProviderSettings | undefined;
  deleting: boolean;
  onEdit: () => void;
  onDelete: () => void;
}) {
  return (
    <Field orientation="horizontal">
      <FieldContent>
        {/* Not a FieldLabel: this row labels nothing focusable. */}
        <FieldTitle>{provider.name}</FieldTitle>
        <FieldDescription>
          {provider.model} · {provider.baseUrl}
          {provider.hasKey ? " · key stored" : ""}
        </FieldDescription>
      </FieldContent>
      <div className="flex shrink-0 items-center gap-1">
        <UsedBy ai={ai} providerId={provider.id} />
        <Button size="small" variant="transparent" onClick={onEdit}>
          Edit
        </Button>
        <Button
          size="small"
          variant="transparent"
          iconOnly
          aria-label={`Remove ${provider.name}`}
          disabled={deleting}
          onClick={onDelete}
        >
          <Trash2 />
        </Button>
      </div>
    </Field>
  );
}

export function AIPane() {
  const { data: ai } = useAIProviders();
  const saveProvider = useAIProviderAction<ProviderDraft>("ai:saveProvider");
  const deleteProvider = useAIProviderAction<{ id: string }>("ai:deleteProvider");
  const setAICheck = useAIProviderAction<{ providerId: string | null }>("ai:setAICheck");
  const claudeCheck = useMutation({ mutationFn: checkClaudeCode });

  const { data } = useBlocklist();
  const updateInstructions = useCommand();

  const [editing, setEditing] = useState<
    { provider: AIProviderView } | { kind: ProviderKind } | null
  >(null);
  const [draftInstructions, setDraftInstructions] = useState<string | null>(null);

  const providers = ai?.providers ?? [];
  const chatProviders = providers.filter((provider) => provider.kind === "chat");
  const decisionProviders = providers.filter((provider) => provider.kind === "decisions");
  // Check with the Claude model something actually uses, so the answer means something.
  const claudeModel =
    [ai?.negotiator, ai?.assistant].find((ref) => ref?.providerId === CLAUDE_CODE_PROVIDER_ID)
      ?.model ?? CLAUDE_CODE_MODELS[0].value;
  const claudeResult = claudeCheck.isPending ? null : (claudeCheck.data ?? null);
  const policy = data?.policy;
  const instructions = draftInstructions ?? policy?.customInstructions ?? "";

  const commitInstructions = () => {
    if (!policy || instructions === policy.customInstructions) return;
    updateInstructions.mutate(
      settingCommands.change({ type: "setExtraInstructions", text: instructions }),
    );
  };

  const rowFor = (provider: AIProviderView) => (
    <ProviderRow
      key={provider.id}
      provider={provider}
      ai={ai}
      deleting={deleteProvider.isPending}
      onEdit={() => setEditing({ provider })}
      onDelete={() => deleteProvider.mutate({ id: provider.id })}
    />
  );

  return (
    <>
      <FieldSet
        title="Models"
        description="Each part of the app uses its own model, from the providers below."
      >
        <FieldGroup>
          <Field orientation="horizontal">
            <FieldContent>
              <FieldLabel htmlFor="negotiator-model">Negotiator</FieldLabel>
              <FieldDescription>
                Judges your reasons at the block screen.
              </FieldDescription>
            </FieldContent>
            <ModelSelect use="negotiator" id="negotiator-model" />
          </Field>
          <Field orientation="horizontal">
            <FieldContent>
              <FieldLabel htmlFor="assistant-model">Assistant</FieldLabel>
              <FieldDescription>
                Changes your lists when you ask. You can also switch it from the chat.
              </FieldDescription>
            </FieldContent>
            <ModelSelect use="assistant" id="assistant-model" />
          </Field>
          <Field orientation="horizontal">
            <FieldContent>
              <FieldLabel htmlFor="ai-check-model">
                AI check
                {ai && ai.aiCheck === null ? <Badge color="orange">Not set up</Badge> : null}
              </FieldLabel>
              <FieldDescription>
                {decisionProviders.length === 0
                  ? "For lists set to AI check. It needs a decision model like Jev, from TypeSafe or OpenRouter."
                  : "For lists set to AI check: settles clear cases in about a second, and hands unclear ones to the negotiator."}
              </FieldDescription>
            </FieldContent>
            {/* Nothing to choose yet: the row's control is the way to add one. */}
            {ai && decisionProviders.length === 0 ? (
              <Button onClick={() => setEditing({ kind: "decisions" })}>Set Up Jev…</Button>
            ) : (
              <Select
                value={ai?.aiCheck ?? AI_CHECK_OFF}
                disabled={!ai || setAICheck.isPending}
                onValueChange={(value) =>
                  setAICheck.mutate({ providerId: value === AI_CHECK_OFF ? null : value })
                }
              >
                <SelectTrigger id="ai-check-model">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={AI_CHECK_OFF} sublabel="Lists set to AI check just negotiate">
                    Off
                  </SelectItem>
                  {decisionProviders.map((provider) => (
                    <SelectItem key={provider.id} value={provider.id} sublabel={provider.model}>
                      {provider.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            )}
          </Field>
        </FieldGroup>
      </FieldSet>

      <FieldSet
        title="Chat providers"
        description="Write replies. They answer the negotiator and the Assistant."
      >
        <FieldGroup>
          <Field orientation="horizontal">
            <FieldContent>
              <FieldTitle>Claude Code</FieldTitle>
              <FieldDescription>
                {claudeCheck.isPending
                  ? "Checking… this sends one tiny request."
                  : "Uses the claude CLI on this Mac and the subscription it’s signed in with. No key needed."}
              </FieldDescription>
            </FieldContent>
            <div className="flex shrink-0 items-center gap-1">
              <UsedBy ai={ai} providerId={CLAUDE_CODE_PROVIDER_ID} />
              <Button
                size="small"
                variant="transparent"
                disabled={claudeCheck.isPending}
                onClick={() => claudeCheck.mutate(claudeModel)}
              >
                Check
              </Button>
            </div>
          </Field>

          {claudeResult ? (
            <Callout color={claudeResult.ok ? "green" : "red"} role="status">
              {claudeResult.message}
            </Callout>
          ) : null}

          {chatProviders.map(rowFor)}

          <Field>
            <Button size="small" onClick={() => setEditing({ kind: "chat" })}>
              Add Chat Provider…
            </Button>
          </Field>
        </FieldGroup>
      </FieldSet>

      <FieldSet
        title="Decision providers"
        description="Answer typed questions with probabilities instead of writing a reply, in about a second. They answer the AI check."
      >
        <FieldGroup>
          {decisionProviders.map(rowFor)}
          <Field
            description={
              decisionProviders.length === 0
                ? "None yet. Jev is available from TypeSafe or OpenRouter."
                : undefined
            }
          >
            <Button size="small" onClick={() => setEditing({ kind: "decisions" })}>
              Add Decision Provider…
            </Button>
          </Field>
        </FieldGroup>
      </FieldSet>

      <FieldSet title="Negotiator">
        <FieldGroup>
          <Field orientation="vertical">
            <FieldContent>
              <FieldLabel htmlFor="custom-instructions">Extra instructions</FieldLabel>
              <FieldDescription>
                Added to the negotiator&rsquo;s own instructions rather than replacing them, so it
                still has to weigh your reason against your limits. Use this for how it should
                behave — how strict, what to ask for, what tone. Put what you&rsquo;re allowed to do
                under House rules instead — the AI check reads house rules, not these.
              </FieldDescription>
            </FieldContent>
            <Textarea
              id="custom-instructions"
              maxLength={MAX_CUSTOM_INSTRUCTIONS}
              placeholder="Be sceptical. Make me name the specific thing I'll do, not just the site."
              value={instructions}
              onChange={(event) => setDraftInstructions(event.target.value)}
              onBlur={commitInstructions}
            />
          </Field>
        </FieldGroup>
      </FieldSet>

      {editing === null ? null : (
        <ProviderDialog
          key={"provider" in editing ? editing.provider.id : `new-${editing.kind}`}
          provider={"provider" in editing ? editing.provider : null}
          kind={"provider" in editing ? editing.provider.kind : editing.kind}
          canStoreKeys={ai?.canStoreKeys ?? true}
          onClose={() => setEditing(null)}
          onSave={async (draft) => {
            await saveProvider.mutateAsync(draft);
            setEditing(null);
          }}
        />
      )}
    </>
  );
}
