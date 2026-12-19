/**
 * What to do during a break, shown one at a time on the break screen.
 * Written for Block List; Stretchly's idea lists were the inspiration.
 *
 * Pure: nothing here touches disk or the network.
 */

import type { BreakKind } from "./break-settings.js";

export interface BreakIdea {
  title: string;
  text: string;
}

export const BREAK_IDEAS: Record<BreakKind, BreakIdea[]> = {
  eye: [
    { title: "Look far away", text: "Find something at least 20 feet away and rest your eyes on it." },
    { title: "Blink slowly", text: "Close your eyes fully, then open them. Do it ten times." },
    { title: "Out the window", text: "Look outside and follow something that moves." },
    { title: "Palm your eyes", text: "Rub your hands warm and cup them over your closed eyes." },
    { title: "Trace a square", text: "Move your eyes slowly around the edges of the room." },
    { title: "Unclench", text: "Relax your jaw, drop your shoulders, and breathe out slowly." },
  ],
  long: [
    { title: "Stand up", text: "Get up and walk around. Fetch some water on the way." },
    { title: "Stretch your back", text: "Reach up high, then fold forward and let your arms hang." },
    { title: "Roll your shoulders", text: "Ten slow circles backwards, then ten forwards." },
    { title: "Open the window", text: "Get some fresh air and look at the sky for a minute." },
    { title: "Loosen your wrists", text: "Shake out your hands, then stretch each finger back gently." },
    { title: "Go for a lap", text: "Walk to the far end of the room, or the building, and back." },
  ],
};

/** A stable pick for a given moment, so every display shows the same idea. */
export function ideaFor(kind: BreakKind, startedAtMs: number): BreakIdea {
  const ideas = BREAK_IDEAS[kind];
  return ideas[Math.floor(startedAtMs / 1000) % ideas.length];
}
