import { useEffect, useState } from "react";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Callout,
  Field,
  FieldContent,
  FieldDescription,
  FieldGroup,
  FieldLabel,
  FieldSet,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Switch,
  toast,
} from "@/ui/components";
import type { NativeThemeInfo } from "@/ui/ipc";

import { errorMessage } from "../../lib/blocklist";
import { breakCommands, useBreaks } from "../../lib/breaks";
import { useCommand } from "../../lib/commands";

interface LoginItemState {
  openAtLogin: boolean;
  requiresApproval: boolean;
}

const LOGIN_ITEM_QUERY_KEY = ["login-item"] as const;

export function GeneralPane() {
  const [themeInfo, setThemeInfo] = useState<NativeThemeInfo | null>(null);
  const queryClient = useQueryClient();
  const { data: breaks } = useBreaks();
  const changeBreaks = useCommand();

  const loginItem = useQuery({
    queryKey: LOGIN_ITEM_QUERY_KEY,
    queryFn: () => window.blocklist.ipc.invoke<LoginItemState>("app:getLoginItem"),
  });

  const setLoginItem = useMutation({
    mutationFn: (enabled: boolean) =>
      window.blocklist.ipc.invoke<LoginItemState>("app:setLoginItem", enabled),
    onSuccess: (state) => queryClient.setQueryData(LOGIN_ITEM_QUERY_KEY, state),
    onError: (error: unknown) => toast.error(errorMessage(error)),
  });

  const refreshThemeInfo = async () => {
    try {
      setThemeInfo(await window.blocklist.nativeTheme.getInfo());
    } catch (error) {
      toast.error(`Failed to get theme info: ${error}`);
    }
  };

  useEffect(() => {
    void refreshThemeInfo();
  }, []);

  const handleThemeChange = async (value: string) => {
    try {
      await window.blocklist.nativeTheme.setThemeSource(value as "system" | "light" | "dark");
      await refreshThemeInfo();
    } catch (error) {
      toast.error(`Failed to set theme: ${error}`);
    }
  };

  return (
    <FieldSet>
      <FieldGroup>
        <Field orientation="horizontal">
          <FieldContent>
            <FieldLabel htmlFor="theme">Appearance</FieldLabel>
          </FieldContent>
          <Select value={themeInfo?.themeSource ?? "system"} onValueChange={handleThemeChange}>
            <SelectTrigger id="theme">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="system">Auto</SelectItem>
              <SelectItem value="light">Light</SelectItem>
              <SelectItem value="dark">Dark</SelectItem>
            </SelectContent>
          </Select>
        </Field>

        <Field orientation="horizontal">
          <FieldContent>
            <FieldLabel htmlFor="open-at-login">Open at login</FieldLabel>
            <FieldDescription>
              Blocking only runs while Block List is open, so this is what makes it apply before you
              have thought about it.
            </FieldDescription>
          </FieldContent>
          <Switch
            id="open-at-login"
            checked={loginItem.data?.openAtLogin ?? false}
            disabled={loginItem.isPending || setLoginItem.isPending}
            onCheckedChange={(checked) => setLoginItem.mutate(checked)}
          />
        </Field>

        {loginItem.data?.requiresApproval ? (
          <Callout color="orange">
            macOS is holding this until you allow it in System Settings → General → Login Items.
          </Callout>
        ) : null}

        <Field orientation="horizontal">
          <FieldContent>
            <FieldLabel htmlFor="hide-from-sharing">
              Hide break screen from screen sharing
            </FieldLabel>
            <FieldDescription>
              Keeps the break screen out of screenshots, recordings and shared screens, so people on
              a call keep seeing your work. Some meeting apps may still show it.
            </FieldDescription>
          </FieldContent>
          <Switch
            id="hide-from-sharing"
            checked={breaks?.settings.hideFromScreenSharing ?? true}
            disabled={!breaks || changeBreaks.isPending}
            onCheckedChange={(enabled) =>
              changeBreaks.mutate(
                breakCommands.change({ type: "setHideFromScreenSharing", enabled }),
              )
            }
          />
        </Field>
      </FieldGroup>
    </FieldSet>
  );
}
