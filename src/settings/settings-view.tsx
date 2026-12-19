import * as React from "react";

import { Hand, MonitorOff, Palette, ShieldBan, Sparkles } from "lucide-react";
import {
  ScrollArea,
  Sidebar,
  SidebarList,
  SidebarListItem,
  SplitView,
  Toolbar,
  ToolbarContent,
  ToolbarTitle,
} from "@/ui/components";
import { useTheme } from "@/ui/hooks";

import { AIPane } from "./panes/ai-pane";
import { BlockScreenPane } from "./panes/block-screen-pane";
import { BlockingPane } from "./panes/blocking-pane";
import { GeneralPane } from "./panes/general-pane";
import { InterventionsPane } from "./panes/interventions-pane";

interface Section {
  id: string;
  label: string;
  icon: React.ReactNode;
  render: () => React.ReactNode;
}

const SECTIONS: Section[] = [
  { id: "general", label: "General", icon: <Palette />, render: () => <GeneralPane /> },
  { id: "blocking", label: "Blocking", icon: <ShieldBan />, render: () => <BlockingPane /> },
  {
    id: "interventions",
    label: "Interventions",
    icon: <Hand />,
    render: () => <InterventionsPane />,
  },
  { id: "ai", label: "AI", icon: <Sparkles />, render: () => <AIPane /> },
  {
    id: "block-screen",
    label: "Block Screen",
    icon: <MonitorOff />,
    render: () => <BlockScreenPane />,
  },
];

export function SettingsView() {
  useTheme();

  // Opened for a particular pane ("Manage Models…" asks for AI) via the URL hash.
  const [sectionId, setSectionId] = React.useState(
    () => decodeURIComponent(window.location.hash.slice(1)) || SECTIONS[0].id,
  );
  const section = SECTIONS.find((entry) => entry.id === sectionId) ?? SECTIONS[0];

  // …or, when the window is already open, by a broadcast.
  React.useEffect(
    () =>
      window.blocklist.ipc.on("settings:show-section", (_event, next) => {
        if (typeof next === "string") setSectionId(next);
      }),
    [],
  );

  // Close on Escape, unless an interactive element is focused or a popover is open
  React.useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      if (event.defaultPrevented) return;

      const el = document.activeElement;
      if (
        el instanceof HTMLInputElement ||
        el instanceof HTMLTextAreaElement ||
        el instanceof HTMLSelectElement ||
        (el instanceof HTMLElement && el.isContentEditable)
      ) {
        return;
      }

      if (document.querySelector("[data-radix-popper-content-wrapper]")) return;

      event.preventDefault();
      window.blocklist.ipc.invoke("window:closeSettings");
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, []);

  return (
    <div className="h-full">
      <SplitView
        className="h-full"
        storageKey="block-list-settings"
        sidebarSize={{ default: 196, min: 176, max: 240 }}
        sidebar={
          <Sidebar
            toolbar={
              <Toolbar>
                <ToolbarContent>
                  <ToolbarTitle>Settings</ToolbarTitle>
                </ToolbarContent>
              </Toolbar>
            }
          >
            <SidebarList
              items={SECTIONS}
              selectedItem={section}
              onSelectedItemChange={(next) => setSectionId(next.id)}
              getItemKey={(entry) => entry.id}
            >
              {SECTIONS.map((entry) => (
                <SidebarListItem
                  key={entry.id}
                  item={entry}
                  icon={entry.icon}
                  title={entry.label}
                />
              ))}
            </SidebarList>
          </Sidebar>
        }
      >
        <ScrollArea
          className="h-full"
          toolbar={
            <Toolbar>
              <ToolbarContent>
                <ToolbarTitle>{section.label}</ToolbarTitle>
              </ToolbarContent>
            </Toolbar>
          }
        >
          <div className="flex flex-col gap-8 px-4 pb-8">{section.render()}</div>
        </ScrollArea>
      </SplitView>
    </div>
  );
}
