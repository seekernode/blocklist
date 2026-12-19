import { useState } from "react";

import {
  Field,
  FieldContent,
  FieldDescription,
  FieldGroup,
  FieldLabel,
  FieldSet,
  Input,
} from "@/ui/components";

import { useBlocklist } from "../../lib/blocklist";
import { settingCommands, useCommand } from "../../lib/commands";

export function BlockScreenPane() {
  const { data } = useBlocklist();
  const updateBlockPage = useCommand();

  const [draftTitle, setDraftTitle] = useState<string | null>(null);
  const [draftMessage, setDraftMessage] = useState<string | null>(null);

  const title = draftTitle ?? data?.blockPage.title ?? "";
  const message = draftMessage ?? data?.blockPage.message ?? "";

  const commit = () => {
    if (!data) return;
    const nextTitle = title.trim();
    const nextMessage = message.trim();
    if (nextTitle === data.blockPage.title && nextMessage === data.blockPage.message) return;
    updateBlockPage.mutate(
      settingCommands.change({ type: "setBlockPage", title: nextTitle, message: nextMessage }),
    );
  };

  return (
    <FieldSet>
      <FieldGroup>
        <Field orientation="vertical">
          <FieldContent>
            <FieldLabel htmlFor="block-screen-title">Heading</FieldLabel>
            <FieldDescription>What you see when a site is blocked.</FieldDescription>
          </FieldContent>
          <Input
            id="block-screen-title"
            value={title}
            placeholder="Not right now"
            onChange={(event) => setDraftTitle(event.target.value)}
            onBlur={commit}
          />
        </Field>
        <Field orientation="vertical">
          <FieldContent>
            <FieldLabel htmlFor="block-screen-message">Message</FieldLabel>
          </FieldContent>
          <Input
            id="block-screen-message"
            value={message}
            placeholder="This site is on your block list."
            onChange={(event) => setDraftMessage(event.target.value)}
            onBlur={commit}
          />
        </Field>
      </FieldGroup>
    </FieldSet>
  );
}
