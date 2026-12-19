/** Tool input from the command line. */

/** `key=value` pairs, each value read as JSON when it parses, else as text. */
export function parseInput(args: string[]): Record<string, unknown> {
  if (args.length === 1 && args[0].trim().startsWith("{")) {
    return JSON.parse(args[0]) as Record<string, unknown>;
  }
  const input: Record<string, unknown> = {};
  for (const arg of args) {
    const at = arg.indexOf("=");
    if (at <= 0) throw new Error(`Expected key=value or a JSON object, got "${arg}".`);
    const raw = arg.slice(at + 1);
    let value: unknown = raw;
    try {
      value = JSON.parse(raw);
    } catch {
      // Plain text.
    }
    input[arg.slice(0, at)] = value;
  }
  return input;
}
