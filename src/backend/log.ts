import { isTauri } from "../ui/utils";

type Level = "info" | "warn" | "error";

function write(level: Level, scope: string, message: string): void {
  const line = `[${scope}] ${message}`;
  if (level === "error") console.error(line);
  else if (level === "warn") console.warn(line);
  else console.info(line);
  if (isTauri()) {
    void window.blocklist?.ipc.invoke("log:write", { level, message: line }).catch(() => {});
  }
}

/** Lines also reach the app's log file. */
export const logger = {
  info: (scope: string, message: string) => write("info", scope, message),
  warn: (scope: string, message: string) => write("warn", scope, message),
  error: (scope: string, message: string) => write("error", scope, message),
};
