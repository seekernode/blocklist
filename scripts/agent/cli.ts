/**
 * The `scripts/blocklist` command line: the running app's agent tools from a
 * terminal, and its MCP server.
 */

import { appClient, type Client } from "./client";
import { parseInput } from "./input";
import { serve } from "./mcp";

const USAGE = `usage:
  blocklist tools                      list the tools
  blocklist help <tool>                a tool's description and input
  blocklist <tool> [json | key=value ...]
  blocklist mcp                        run the MCP server on stdio
BLOCKLIST_ID picks the app (default: the release build, dev.krzna.blocklist).`;

async function main(args: string[], client: Client): Promise<number> {
  const [command, ...rest] = args;
  if (!command || command === "-h" || command === "--help") {
    console.log(USAGE);
    return command ? 0 : 2;
  }
  if (command === "mcp") {
    serve(client);
    return -1;
  }
  if (command === "tools") {
    for (const tool of await client.listTools()) console.log(`${tool.name}\n  ${tool.description}`);
    return 0;
  }
  if (command === "help") {
    const tool = (await client.listTools()).find((t) => t.name === rest[0]);
    if (!tool) {
      console.error(`No tool called ${rest[0] ?? "(none)"}; see \`blocklist tools\`.`);
      return 2;
    }
    console.log(`${tool.description}\n\n${JSON.stringify(tool.inputSchema, null, 2)}`);
    return 0;
  }
  const result = await client.callTool(command, parseInput(rest));
  (result.status === "error" ? console.error : console.log)(result.output);
  return result.status === "error" ? 1 : 0;
}

main(process.argv.slice(2), appClient())
  .then((code) => {
    if (code >= 0) process.exit(code);
  })
  .catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  });
