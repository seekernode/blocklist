/**
 * What came of running a command — ScreenControl's `CommandResult`.
 *
 * Pure: nothing here touches disk or the network.
 */

export type CommandResult =
  /** The change was made; `summary` is the one line the user and the action log see. */
  | { status: "applied"; summary: string; listId: string | null }
  /** Nothing changed: the input named something ambiguous or unknown. Ask, then retry. */
  | { status: "needsClarification"; question: string; candidates: string[] }
  /** Nothing changed: the command asked for something Block List cannot hold. */
  | { status: "rejected"; reason: string };
