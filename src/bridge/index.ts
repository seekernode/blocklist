/**
 * Installs `window.blocklist`, the object every screen talks to, before any
 * screen code runs. Import this first in each window's entry.
 */
import { isTauri } from "../ui/utils";
import { applyTheme } from "../ui/hooks";
import { createMockAPI } from "./mock";
import { createTauriAPI } from "./tauri";

applyTheme();
window.blocklist = isTauri() ? createTauriAPI() : createMockAPI();
