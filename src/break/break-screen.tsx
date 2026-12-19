import * as React from "react";

import {
  Button,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  Input,
  Text,
  Textarea,
} from "@/ui/components";

import { formatCountdown, useNow } from "../lib/blocklist";
import {
  BREAK_KIND_LABELS,
  breakCommands,
  EMERGENCY_PHRASE,
  matchesEmergencyPhrase,
  reportBreakScreenReady,
  useBreakNegotiation,
  useBreaks,
} from "../lib/breaks";
import { useCommand } from "../lib/commands";

const POSTPONE_PRESETS = [2, 5, 10];
const RING_SIZE = 168;
const RING_STROKE = 6;

/** How much of the break is left, drawn as a ring around the countdown. */
function CountdownRing({ fraction, label }: { fraction: number; label: string }) {
  const radius = (RING_SIZE - RING_STROKE) / 2;
  const circumference = 2 * Math.PI * radius;
  return (
    <div
      className="relative grid place-items-center"
      style={{ width: RING_SIZE, height: RING_SIZE }}
    >
      <svg width={RING_SIZE} height={RING_SIZE} className="-rotate-90" aria-hidden>
        <circle
          cx={RING_SIZE / 2}
          cy={RING_SIZE / 2}
          r={radius}
          fill="none"
          strokeWidth={RING_STROKE}
          className="stroke-current text-quaternary"
        />
        <circle
          cx={RING_SIZE / 2}
          cy={RING_SIZE / 2}
          r={radius}
          fill="none"
          strokeWidth={RING_STROKE}
          strokeLinecap="round"
          strokeDasharray={circumference}
          strokeDashoffset={circumference * (1 - fraction)}
          className="stroke-current text-accent transition-[stroke-dashoffset] duration-300"
        />
      </svg>
      <Text variant="heading1" className="absolute tabular-nums">
        {label}
      </Text>
    </div>
  );
}

/** Asks the negotiator for more time, in negotiate mode. */
function AskForTime() {
  const act = useBreakNegotiation();
  const [open, setOpen] = React.useState(false);
  const [reason, setReason] = React.useState("");
  const [reply, setReply] = React.useState<{ ok: boolean; message: string } | null>(null);

  if (!open) {
    return (
      <Button size="large" onClick={() => setOpen(true)}>
        Ask for More Time…
      </Button>
    );
  }

  return (
    <form
      className="flex w-[min(28rem,80vw)] flex-col gap-2"
      onSubmit={(event) => {
        event.preventDefault();
        act.mutate(reason, { onSuccess: (result) => setReply(result) });
      }}
    >
      <Textarea
        autoFocus
        aria-label="Why you need more time"
        rows={3}
        placeholder="What do you need to finish first?"
        value={reason}
        onChange={(event) => setReason(event.target.value)}
      />
      {reply ? (
        <Text variant="small" color={reply.ok ? "green" : "secondary"} align="center">
          {reply.message}
        </Text>
      ) : null}
      <div className="flex justify-center gap-2">
        <Button type="button" onClick={() => setOpen(false)}>
          Never Mind
        </Button>
        <Button
          type="submit"
          variant="accent"
          disabled={act.isPending || reason.trim().length === 0}
        >
          {act.isPending ? "Asking…" : "Ask"}
        </Button>
      </div>
    </form>
  );
}

/**
 * The way out in any mode: the sentence typed out by hand (pasting is
 * refused), a few times a day. Breaks then pause for a while.
 */
function EmergencyExit({
  left,
  pauseMinutes,
  onClose,
}: {
  left: number;
  pauseMinutes: number;
  onClose: () => void;
}) {
  const act = useCommand();
  const [typed, setTyped] = React.useState("");
  const ready = matchesEmergencyPhrase(typed);

  return (
    <form
      className="flex w-[min(28rem,80vw)] flex-col items-center gap-3"
      onSubmit={(event) => {
        event.preventDefault();
        if (ready) act.mutate(breakCommands.change({ type: "emergencyExit", phrase: typed }));
      }}
    >
      <Text variant="small" color="secondary" align="center">
        {`To end this break and pause breaks for ${pauseMinutes} minutes, type:`}
      </Text>
      <Text variant="strong" align="center">
        {`“${EMERGENCY_PHRASE}”`}
      </Text>
      <Input
        autoFocus
        aria-label="Type the sentence to exit"
        className="w-full"
        autoComplete="off"
        spellCheck={false}
        value={typed}
        onChange={(event) => setTyped(event.target.value)}
        onPaste={(event) => event.preventDefault()}
        onDrop={(event) => event.preventDefault()}
      />
      <div className="flex justify-center gap-2">
        <Button type="button" onClick={onClose}>
          Never Mind
        </Button>
        <Button type="submit" variant="accent" disabled={!ready || act.isPending}>
          Exit Break
        </Button>
      </div>
      <Text variant="small" color="tertiary">
        {`${left} emergency exit${left === 1 ? "" : "s"} left today.`}
      </Text>
    </form>
  );
}

/**
 * The break itself: the window's native material dims the screen, and this
 * draws only the content — what to do, how long is left, and the ways out the
 * skip mode allows.
 */
export function BreakScreen() {
  const { data: view } = useBreaks();
  const act = useCommand();
  const now = useNow(250);

  const [exiting, setExiting] = React.useState(false);

  const phase = view?.phase;
  const canSkip = view?.canSkip ?? false;
  const onBreak = phase?.type === "onBreak";

  // A new break starts with the emergency exit closed.
  React.useEffect(() => {
    if (!onBreak) setExiting(false);
  }, [onBreak]);

  // Tells the break watchdog the break is on screen; a window that never
  // says so is reloaded, then closed.
  const reported = React.useRef(false);
  React.useEffect(() => {
    if (!onBreak || reported.current) return;
    reported.current = true;
    reportBreakScreenReady();
  }, [onBreak]);

  // Escape closes the emergency exit, or skips when the mode allows skipping.
  React.useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      if (exiting) setExiting(false);
      else if (canSkip) act.mutate(breakCommands.change({ type: "skipBreak" }));
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [act, canSkip, exiting]);

  if (!view || !phase || phase.type !== "onBreak") {
    return <div className="h-screen" />;
  }

  const total = phase.endsAtMs - phase.startedAtMs;
  const left = Math.max(0, phase.endsAtMs - now);
  const negotiate = view.settings.skipMode === "negotiate";
  const canPostpone = !negotiate && view.postponesLeft !== 0;
  const emergencyOn = view.settings.emergency.perDay > 0;

  if (exiting && emergencyOn) {
    return (
      <main className="flex h-screen select-none flex-col items-center justify-center gap-10 px-8">
        <CountdownRing fraction={total > 0 ? left / total : 0} label={formatCountdown(left)} />
        {view.emergencyLeft > 0 ? (
          <EmergencyExit
            left={view.emergencyLeft}
            pauseMinutes={view.settings.emergency.pauseMinutes}
            onClose={() => setExiting(false)}
          />
        ) : (
          <div className="flex flex-col items-center gap-3">
            <Text color="secondary" align="center">
              No emergency exits left today.
            </Text>
            <Button onClick={() => setExiting(false)}>Back</Button>
          </div>
        )}
      </main>
    );
  }

  return (
    <main className="relative flex h-screen select-none flex-col items-center justify-center gap-10 px-8">
      <div className="flex max-w-xl flex-col items-center gap-3 text-center">
        <Text variant="small-strong" color="secondary" className="uppercase tracking-widest">
          {BREAK_KIND_LABELS[phase.kind]}
        </Text>
        <Text as="h1" variant="heading1" className="text-5xl leading-tight">
          {view.idea?.title ?? "Take a breath"}
        </Text>
        <Text variant="extra-large" color="secondary">
          {view.idea?.text ?? "Look away from the screen for a moment."}
        </Text>
      </div>

      <CountdownRing fraction={total > 0 ? left / total : 0} label={formatCountdown(left)} />

      <div className="flex min-h-10 flex-col items-center gap-3">
        <div className="flex items-center gap-2">
          {canPostpone ? (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button size="large" disabled={act.isPending}>
                  Postpone…
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent side="top">
                {POSTPONE_PRESETS.map((minutes) => (
                  <DropdownMenuItem
                    key={minutes}
                    onSelect={() =>
                      act.mutate(breakCommands.change({ type: "postponeBreak", minutes }))
                    }
                  >
                    {`${minutes} Minutes`}
                  </DropdownMenuItem>
                ))}
              </DropdownMenuContent>
            </DropdownMenu>
          ) : null}
          {canSkip ? (
            <Button
              size="large"
              disabled={act.isPending}
              onClick={() => act.mutate(breakCommands.change({ type: "skipBreak" }))}
            >
              Skip
            </Button>
          ) : null}
        </div>
        {negotiate ? <AskForTime /> : null}
        {view.postponesLeft !== null && !negotiate ? (
          <Text variant="small" color="tertiary">
            {view.postponesLeft === 0
              ? "No postpones left for this break."
              : `${view.postponesLeft} postpone${view.postponesLeft === 1 ? "" : "s"} left for this break.`}
          </Text>
        ) : null}
      </div>

      {emergencyOn ? (
        <div className="absolute inset-x-0 bottom-8 flex justify-center">
          <Button variant="transparent" size="small" onClick={() => setExiting(true)}>
            Emergency Exit…
          </Button>
        </div>
      ) : null}
    </main>
  );
}
