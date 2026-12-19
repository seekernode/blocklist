import * as React from "react";

import { AppWindow, Asterisk, Globe, ListChecks, Pause, Regex, TextSearch } from "lucide-react";
import { getFileIconUrl } from "@/ui/utils";
import { isRegexPattern } from "@main/domain/engine/pattern-match";

import type { BlockRule, Grant } from "../lib/blocklist";
import { useAppPath } from "../lib/installed-apps";
import { SymbolTile, type IconSize } from "./symbol-tile";

const APP_POINTS: Record<IconSize, number> = { row: 32, sidebar: 16 };
const FAVICON_POINTS: Record<IconSize, number> = { row: 20, sidebar: 16 };

function preventMenu(event: React.MouseEvent) {
  event.preventDefault();
}

function AppIcon({ path, size }: { path: string | null; size: IconSize }) {
  const [failed, setFailed] = React.useState(false);

  if (path === null || failed) {
    return (
      <SymbolTile size={size}>
        <AppWindow />
      </SymbolTile>
    );
  }

  const points = APP_POINTS[size];
  return (
    <img
      src={getFileIconUrl(path, { size: points })}
      alt=""
      width={points}
      height={points}
      className="shrink-0 object-contain"
      loading="lazy"
      decoding="async"
      draggable={false}
      onContextMenu={preventMenu}
      onError={() => setFailed(true)}
    />
  );
}

/**
 * The site's own favicon, asked of the site itself rather than a favicon
 * service, so the list of what you block is never sent to a third party.
 * Sites without one — or ones the system proxy is blocking — get a globe.
 */
function SiteIcon({ host, size }: { host: string; size: IconSize }) {
  const [failed, setFailed] = React.useState(false);

  if (failed || host.length === 0) {
    return (
      <SymbolTile size={size}>
        <Globe />
      </SymbolTile>
    );
  }

  const points = FAVICON_POINTS[size];
  const image = (
    <img
      src={`https://${host}/favicon.ico`}
      alt=""
      width={points}
      height={points}
      className="shrink-0 object-contain"
      loading="lazy"
      decoding="async"
      referrerPolicy="no-referrer"
      draggable={false}
      onContextMenu={preventMenu}
      onError={() => setFailed(true)}
    />
  );
  return size === "sidebar" ? image : <SymbolTile size={size}>{image}</SymbolTile>;
}

function hostOf(rule: BlockRule): string {
  return rule.kind === "url" ? (rule.value.split("/")[0] ?? "") : rule.value;
}

export function RuleIcon({ rule, size = "row" }: { rule: BlockRule; size?: IconSize }) {
  const appPath = useAppPath();

  if (rule.kind === "app") {
    const path = appPath(rule.value);
    return <AppIcon key={path ?? ""} path={path} size={size} />;
  }
  if (rule.kind === "text") {
    return (
      <SymbolTile size={size}>
        <TextSearch />
      </SymbolTile>
    );
  }
  if (rule.kind === "pattern") {
    return (
      <SymbolTile size={size}>{isRegexPattern(rule.value) ? <Regex /> : <Asterisk />}</SymbolTile>
    );
  }
  const host = hostOf(rule);
  return <SiteIcon key={host} host={host} size={size} />;
}

export function GrantIcon({ grant, size = "row" }: { grant: Grant; size?: IconSize }) {
  const appPath = useAppPath();

  if (grant.kind === "global") {
    return (
      <SymbolTile size={size}>
        <Pause />
      </SymbolTile>
    );
  }
  if (grant.kind === "list") {
    return (
      <SymbolTile size={size}>
        <ListChecks />
      </SymbolTile>
    );
  }
  if (grant.kind === "app") {
    const path = appPath(grant.target);
    return <AppIcon key={path ?? ""} path={path} size={size} />;
  }
  return <SiteIcon key={grant.target} host={grant.target} size={size} />;
}
