import * as React from "react";
import { AlertDialog as AlertPrimitive, Dialog as DialogPrimitive, Tabs as TabsPrimitive } from "radix-ui";

import { cn } from "../utils";
import { Button } from "./primitives";

type Size = "small" | "medium" | "large" | "xl" | "2xl";

const WIDTHS: Record<Size, string> = {
  small: "w-[360px]",
  medium: "w-[440px]",
  large: "w-[560px]",
  xl: "w-[680px]",
  "2xl": "w-[800px]",
};

const overlay = "fixed inset-0 z-40 bg-black/15 data-[state=open]:animate-in dark:bg-black/30";
const panel =
  "fixed top-1/2 left-1/2 z-50 flex max-h-[calc(100vh-4rem)] max-w-[calc(100vw-2rem)] -translate-x-1/2 -translate-y-1/2 flex-col gap-4 rounded-2xl bg-window p-5 text-regular text-primary shadow-[0_0_0_0.5px_rgb(0_0_0/0.2),0_20px_60px_rgb(0_0_0/0.3)] backdrop-blur-2xl outline-none dark:shadow-[0_0_0_0.5px_rgb(255_255_255/0.15),0_20px_60px_rgb(0_0_0/0.6)]";

interface SideAction {
  label: React.ReactNode;
  onClick: () => void | Promise<void>;
}

export interface DialogProps {
  open?: boolean;
  defaultOpen?: boolean;
  onOpenChange?: (open: boolean) => void;
  trigger?: React.ReactNode;
  title?: React.ReactNode;
  description?: React.ReactNode;
  onConfirm?: () => void | Promise<void>;
  confirmLabel?: React.ReactNode;
  confirmVariant?: "accent" | "destructive";
  confirmDisabled?: boolean;
  destructiveAction?: SideAction;
  secondaryAction?: SideAction;
  size?: Size;
  children?: React.ReactNode;
}

function useControllable(open: boolean | undefined, defaultOpen: boolean | undefined, onOpenChange?: (open: boolean) => void) {
  const [inner, setInner] = React.useState(defaultOpen ?? false);
  const value = open ?? inner;
  const set = React.useCallback(
    (next: boolean) => {
      if (open === undefined) setInner(next);
      onOpenChange?.(next);
    },
    [open, onOpenChange],
  );
  return [value, set] as const;
}

export function Dialog({
  open,
  defaultOpen,
  onOpenChange,
  trigger,
  title,
  description,
  onConfirm,
  confirmLabel = "Done",
  confirmVariant = "accent",
  confirmDisabled,
  destructiveAction,
  secondaryAction,
  size = "medium",
  children,
}: DialogProps) {
  const [isOpen, setOpen] = useControllable(open, defaultOpen, onOpenChange);
  const [pending, setPending] = React.useState(false);

  const run = async (action: () => void | Promise<void>, close: boolean) => {
    setPending(true);
    try {
      await action();
      if (close) setOpen(false);
    } catch {
      // The caller reports the failure (usually a toast); the dialog stays open.
    } finally {
      setPending(false);
    }
  };

  return (
    <DialogPrimitive.Root open={isOpen} onOpenChange={setOpen}>
      {trigger ? <DialogPrimitive.Trigger asChild>{trigger}</DialogPrimitive.Trigger> : null}
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay className={overlay} />
        <DialogPrimitive.Content
          className={cn(panel, WIDTHS[size])}
          onKeyDown={(event) => {
            const target = event.target as HTMLElement;
            if (
              event.key === "Enter" &&
              !event.shiftKey &&
              onConfirm &&
              !confirmDisabled &&
              !pending &&
              target.tagName !== "TEXTAREA" &&
              target.tagName !== "BUTTON" &&
              !target.closest("[role=listbox],[role=menu]")
            ) {
              event.preventDefault();
              void run(onConfirm, true);
            }
          }}
        >
          <div className="flex flex-col gap-1">
            {title ? <DialogPrimitive.Title className="text-large font-semibold">{title}</DialogPrimitive.Title> : <DialogPrimitive.Title className="sr-only">Dialog</DialogPrimitive.Title>}
            {description ? (
              <DialogPrimitive.Description className="text-regular text-secondary">{description}</DialogPrimitive.Description>
            ) : (
              <DialogPrimitive.Description className="sr-only" />
            )}
          </div>
          {children !== undefined ? <div className="-mx-5 min-h-0 flex-1 overflow-y-auto px-5">{children}</div> : null}
          {onConfirm || destructiveAction || secondaryAction ? (
            <div className="flex items-center gap-2">
              {destructiveAction ? (
                <Button variant="filled" className="text-support-red" disabled={pending} onClick={() => void run(destructiveAction.onClick, false)}>
                  {destructiveAction.label}
                </Button>
              ) : null}
              {secondaryAction ? (
                <Button disabled={pending} onClick={() => void run(secondaryAction.onClick, false)}>
                  {secondaryAction.label}
                </Button>
              ) : null}
              <div className="flex-1" />
              <DialogPrimitive.Close asChild>
                <Button>Cancel</Button>
              </DialogPrimitive.Close>
              {onConfirm ? (
                <Button variant={confirmVariant} disabled={confirmDisabled || pending} onClick={() => void run(onConfirm, true)}>
                  {confirmLabel}
                </Button>
              ) : null}
            </div>
          ) : null}
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}

export function AlertDialog({
  open,
  onOpenChange,
  title,
  description,
  confirmLabel = "OK",
  confirmVariant = "accent",
  onConfirm,
  cancelLabel = "Cancel",
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: React.ReactNode;
  description?: React.ReactNode;
  confirmLabel?: React.ReactNode;
  confirmVariant?: "accent" | "destructive";
  onConfirm: () => void | Promise<void>;
  cancelLabel?: React.ReactNode;
}) {
  const [pending, setPending] = React.useState(false);
  return (
    <AlertPrimitive.Root open={open} onOpenChange={onOpenChange}>
      <AlertPrimitive.Portal>
        <AlertPrimitive.Overlay className={overlay} />
        <AlertPrimitive.Content className={cn(panel, "w-[300px] items-center p-4 text-center")}>
          <AlertPrimitive.Title className="text-regular font-semibold">{title}</AlertPrimitive.Title>
          {description ? (
            <AlertPrimitive.Description className="text-small text-secondary">{description}</AlertPrimitive.Description>
          ) : null}
          <div className="flex w-full flex-col gap-2">
            <Button
              variant={confirmVariant}
              className="w-full"
              disabled={pending}
              onClick={async () => {
                setPending(true);
                try {
                  await onConfirm();
                  onOpenChange(false);
                } finally {
                  setPending(false);
                }
              }}
            >
              {confirmLabel}
            </Button>
            <AlertPrimitive.Cancel asChild>
              <Button className="w-full">{cancelLabel}</Button>
            </AlertPrimitive.Cancel>
          </div>
        </AlertPrimitive.Content>
      </AlertPrimitive.Portal>
    </AlertPrimitive.Root>
  );
}

// ---------------------------------------------------------------------------
// Tabs

export const TabsRoot = TabsPrimitive.Root;

/** The tab strip. `filled` is the macOS segmented control look. */
export function Tabs({
  className,
  variant = "filled",
  ...props
}: React.ComponentProps<typeof TabsPrimitive.List> & { variant?: "filled" | "underline" }) {
  return (
    <TabsPrimitive.List
      data-variant={variant}
      className={cn(
        variant === "filled"
          ? "inline-flex h-7 items-center gap-0.5 rounded-lg bg-control p-0.5"
          : "flex items-center gap-4 border-b border-separator",
        className,
      )}
      {...props}
    />
  );
}

export function TabsTrigger({ className, ...props }: React.ComponentProps<typeof TabsPrimitive.Trigger>) {
  return (
    <TabsPrimitive.Trigger
      className={cn(
        "inline-flex h-6 items-center justify-center rounded-md px-3 text-regular text-primary outline-none data-[state=active]:bg-white data-[state=active]:shadow-[0_0_0_0.5px_rgb(0_0_0/0.1),0_1px_2px_rgb(0_0_0/0.12)] dark:data-[state=active]:bg-white/25",
        className,
      )}
      {...props}
    />
  );
}

export function TabsContent({ className, ...props }: React.ComponentProps<typeof TabsPrimitive.Content>) {
  return <TabsPrimitive.Content className={cn("outline-none", className)} {...props} />;
}
