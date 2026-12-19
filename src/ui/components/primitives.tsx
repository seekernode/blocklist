import * as React from "react";
import { cva, type VariantProps } from "class-variance-authority";
import { Slot, Switch as SwitchPrimitive, Toggle, Tooltip } from "radix-ui";
import { Toaster as Sonner, toast } from "sonner";

import { cn } from "../utils";

export { toast };

// ---------------------------------------------------------------------------
// Text

const textVariants = cva("", {
  variants: {
    variant: {
      heading1: "text-heading1 font-bold",
      heading2: "text-heading2 font-semibold",
      "extra-large": "text-extra-large",
      "extra-large-strong": "text-extra-large font-semibold",
      large: "text-large",
      "large-strong": "text-large font-semibold",
      regular: "text-regular",
      strong: "text-regular font-semibold",
      small: "text-small",
      "small-strong": "text-small font-semibold",
      mini: "text-mini",
      "mini-strong": "text-mini font-semibold",
      mono: "text-regular font-mono",
      "mono-strong": "text-regular font-mono font-semibold",
      "small-mono": "text-small font-mono",
    },
    color: {
      inherit: "",
      primary: "text-primary",
      secondary: "text-secondary",
      tertiary: "text-tertiary",
      quaternary: "text-quaternary",
      disabled: "text-disabled",
      accent: "text-accent",
      link: "text-accent",
      red: "text-support-red",
      orange: "text-support-orange",
      yellow: "text-support-yellow",
      green: "text-support-green",
      blue: "text-support-blue",
      purple: "text-support-purple",
      magenta: "text-support-magenta",
    },
    align: { left: "text-left", center: "text-center", right: "text-right", start: "text-start", end: "text-end" },
  },
  defaultVariants: { variant: "regular", color: "inherit" },
});

export type TextProps = Omit<React.HTMLAttributes<HTMLElement>, "color"> &
  VariantProps<typeof textVariants> & {
    as?: React.ElementType;
    truncate?: boolean;
  };

export function Text({ as: Tag = "span", variant, color, align, truncate, className, ...props }: TextProps) {
  return (
    <Tag
      className={cn(textVariants({ variant, color, align }), truncate && "truncate", Tag === "span" && truncate && "block", className)}
      {...props}
    />
  );
}

// ---------------------------------------------------------------------------
// Button

const buttonVariants = cva(
  "inline-flex select-none items-center justify-center gap-1.5 whitespace-nowrap font-medium transition-colors disabled:pointer-events-none disabled:opacity-40 [&_svg:not([class*='size-'])]:size-4",
  {
    variants: {
      variant: {
        default:
          "bg-white text-primary shadow-[0_0_0_0.5px_rgb(0_0_0/0.12),0_1px_1.5px_rgb(0_0_0/0.1)] hover:bg-neutral-50 active:bg-neutral-100 dark:bg-white/15 dark:shadow-[0_0_0_0.5px_rgb(255_255_255/0.08)] dark:hover:bg-white/20 dark:active:bg-white/25",
        accent: "bg-accent text-white shadow-[0_1px_1.5px_rgb(0_0_0/0.15)] hover:brightness-105 active:brightness-95",
        destructive: "bg-support-red text-white hover:brightness-105 active:brightness-95",
        filled: "bg-control text-primary hover:bg-control-hover",
        muted: "bg-well text-primary hover:bg-control",
        transparent: "bg-transparent text-secondary hover:bg-control hover:text-primary active:bg-control-hover",
      },
      size: {
        small: "h-6 rounded-md px-2 text-small",
        regular: "h-7 rounded-md px-3 text-regular",
        large: "h-9 rounded-lg px-4 text-large",
      },
      iconOnly: { true: "px-0", false: "" },
    },
    compoundVariants: [
      { iconOnly: true, size: "small", class: "w-6" },
      { iconOnly: true, size: "regular", class: "w-7" },
      { iconOnly: true, size: "large", class: "w-9" },
    ],
    defaultVariants: { variant: "default", size: "regular", iconOnly: false },
  },
);

export type ButtonProps = React.ButtonHTMLAttributes<HTMLButtonElement> &
  VariantProps<typeof buttonVariants> & { asChild?: boolean };

/** Toolbars and sidebar headers make their buttons quieter by default. */
export const ButtonDefaults = React.createContext<Pick<ButtonProps, "variant" | "size">>({});

export const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  { variant, size, iconOnly, asChild, className, type = "button", ...props },
  ref,
) {
  const defaults = React.useContext(ButtonDefaults);
  const Comp = asChild ? Slot.Root : "button";
  return (
    <Comp
      ref={ref}
      type={asChild ? undefined : type}
      className={cn(
        buttonVariants({
          variant: variant ?? defaults.variant,
          size: size ?? defaults.size,
          iconOnly: iconOnly ?? false,
        }),
        className,
      )}
      {...props}
    />
  );
});

// ---------------------------------------------------------------------------
// Badge, Callout, Status

type SupportColor = "secondary" | "accent" | "red" | "orange" | "yellow" | "green" | "blue" | "purple" | "magenta";

const tintClasses: Record<SupportColor, string> = {
  secondary: "bg-control text-secondary",
  accent: "bg-accent-10 text-accent",
  red: "bg-support-red-10 text-support-red",
  orange: "bg-support-orange-10 text-support-orange",
  yellow: "bg-support-yellow-10 text-[color-mix(in_srgb,var(--color-support-yellow)_70%,black)] dark:text-support-yellow",
  green: "bg-support-green-10 text-[color-mix(in_srgb,var(--color-support-green)_75%,black)] dark:text-support-green",
  blue: "bg-support-blue-10 text-support-blue",
  purple: "bg-support-purple-10 text-support-purple",
  magenta: "bg-support-magenta-10 text-support-magenta",
};

export function Badge({
  color = "secondary",
  className,
  ...props
}: Omit<React.HTMLAttributes<HTMLSpanElement>, "color"> & { color?: SupportColor }) {
  return (
    <span
      className={cn("inline-flex h-5 shrink-0 items-center rounded-md px-1.5 text-small font-medium", tintClasses[color], className)}
      {...props}
    />
  );
}

export function Callout({
  color = "secondary",
  size,
  actions,
  className,
  children,
  ...props
}: Omit<React.HTMLAttributes<HTMLDivElement>, "color"> & {
  color?: SupportColor;
  size?: "small" | "regular";
  actions?: React.ReactNode;
}) {
  return (
    <div
      className={cn(
        "flex items-center gap-3 rounded-xl",
        size === "small" ? "px-3 py-2 text-small" : "px-4 py-3",
        color === "secondary" ? "bg-well text-secondary" : tintClasses[color],
        className,
      )}
      {...props}
    >
      <div className="min-w-0 flex-1 text-pretty">{children}</div>
      {actions ? <div className="flex shrink-0 items-center gap-2 text-primary">{actions}</div> : null}
    </div>
  );
}

export function Status({
  variant = "default",
  className,
  ...props
}: React.HTMLAttributes<HTMLSpanElement> & { variant?: "default" | "error" | "success" | "warning" }) {
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-small font-medium shadow-sm",
        variant === "error" && "bg-support-red text-white",
        variant === "warning" && "bg-support-orange text-white",
        variant === "success" && "bg-support-green text-white",
        variant === "default" && "bg-control text-secondary",
        className,
      )}
      {...props}
    />
  );
}

// ---------------------------------------------------------------------------
// Inputs

const fieldControl =
  "w-full rounded-md bg-white px-2 text-regular text-primary shadow-[0_0_0_0.5px_rgb(0_0_0/0.15),inset_0_0.5px_1px_rgb(0_0_0/0.06)] outline-none placeholder:text-tertiary focus-visible:outline-[3px] focus-visible:outline-accent/50 disabled:opacity-50 aria-invalid:shadow-[0_0_0_1px_var(--color-support-red)] dark:bg-white/8 dark:shadow-[0_0_0_0.5px_rgb(255_255_255/0.12)]";

export const Input = React.forwardRef<
  HTMLInputElement,
  Omit<React.InputHTMLAttributes<HTMLInputElement>, "size"> & { size?: "small" | "regular" | "large" }
>(function Input({ className, size = "regular", ...props }, ref) {
  return (
    <input
      ref={ref}
      className={cn(fieldControl, size === "small" ? "h-6" : size === "large" ? "h-9 text-large" : "h-7", className)}
      {...props}
    />
  );
});

export const Textarea = React.forwardRef<
  HTMLTextAreaElement,
  React.TextareaHTMLAttributes<HTMLTextAreaElement> & { size?: "small" | "regular" | "large" }
>(function Textarea({ className, size = "regular", rows, ...props }, ref) {
  return (
    <textarea
      ref={ref}
      rows={rows ?? (size === "large" ? 6 : 3)}
      className={cn(fieldControl, "resize-none py-1.5 leading-[17px]", className)}
      {...props}
    />
  );
});

export function Switch({
  className,
  size,
  ...props
}: React.ComponentProps<typeof SwitchPrimitive.Root> & { size?: "small" | "regular" }) {
  const small = size === "small";
  return (
    <SwitchPrimitive.Root
      className={cn(
        "relative inline-flex shrink-0 items-center rounded-full bg-foreground-10 transition-colors outline-none data-[state=checked]:bg-accent disabled:opacity-40 shadow-[inset_0_0_0_0.5px_rgb(0_0_0/0.06)]",
        small ? "h-4 w-[26px]" : "h-[22px] w-[38px]",
        className,
      )}
      {...props}
    >
      <SwitchPrimitive.Thumb
        className={cn(
          "block rounded-full bg-white shadow-[0_0.5px_2px_rgb(0_0_0/0.3)] transition-transform data-[state=unchecked]:translate-x-[2px]",
          small ? "size-3 data-[state=checked]:translate-x-[12px]" : "size-[18px] data-[state=checked]:translate-x-[18px]",
        )}
      />
    </SwitchPrimitive.Root>
  );
}

export function NumberInput({
  value,
  onValueChange,
  min,
  max,
  unit,
  size,
  className,
  placeholder,
  id,
  ...props
}: {
  value: number | null;
  onValueChange?: (value: number | null) => void;
  min?: number;
  max?: number;
  unit?: string;
  size?: "small" | "regular";
  className?: string;
  placeholder?: string;
  id?: string;
  "aria-label"?: string;
}) {
  const [draft, setDraft] = React.useState(value === null ? "" : String(value));
  React.useEffect(() => setDraft(value === null ? "" : String(value)), [value]);

  const commit = (raw: string) => {
    const trimmed = raw.trim();
    if (trimmed === "") {
      if (value !== null) onValueChange?.(null);
      return;
    }
    let next = Number(trimmed);
    if (!Number.isFinite(next)) {
      setDraft(value === null ? "" : String(value));
      return;
    }
    next = Math.round(next);
    if (min !== undefined) next = Math.max(min, next);
    if (max !== undefined) next = Math.min(max, next);
    setDraft(String(next));
    if (next !== value) onValueChange?.(next);
  };

  const step = (delta: number) => commit(String((value ?? min ?? 0) + delta));

  return (
    <div className={cn("relative flex items-center", className)}>
      <input
        id={id}
        inputMode="numeric"
        className={cn(fieldControl, size === "small" ? "h-6" : "h-7", "pr-12 tabular-nums")}
        value={draft}
        placeholder={placeholder}
        onChange={(event) => setDraft(event.target.value)}
        onBlur={(event) => commit(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Enter") commit((event.target as HTMLInputElement).value);
          if (event.key === "ArrowUp") {
            event.preventDefault();
            step(1);
          }
          if (event.key === "ArrowDown") {
            event.preventDefault();
            step(-1);
          }
        }}
        {...props}
      />
      {unit ? <span className="pointer-events-none absolute right-6 text-small text-tertiary">{unit}</span> : null}
      <div className="absolute right-1 flex flex-col">
        <button type="button" tabIndex={-1} aria-hidden className="h-2.5 px-0.5 text-[8px] leading-none text-secondary hover:text-primary" onClick={() => step(1)}>
          ▲
        </button>
        <button type="button" tabIndex={-1} aria-hidden className="h-2.5 px-0.5 text-[8px] leading-none text-secondary hover:text-primary" onClick={() => step(-1)}>
          ▼
        </button>
      </div>
    </div>
  );
}

/** "HH:MM" 24-hour value, edited with the native time input. */
export function TimeField({
  value,
  onValueChange,
  size,
  className,
  ...props
}: {
  value: string;
  onValueChange?: (value: string) => void;
  size?: "small" | "regular";
  className?: string;
  "aria-label"?: string;
}) {
  return (
    <input
      type="time"
      value={value}
      onChange={(event) => {
        if (event.target.value) onValueChange?.(event.target.value);
      }}
      className={cn(fieldControl, "w-auto tabular-nums", size === "small" ? "h-6" : "h-7", className)}
      {...props}
    />
  );
}

export function ToggleButton({
  className,
  size,
  radius,
  ...props
}: React.ComponentProps<typeof Toggle.Root> & { size?: "small" | "regular"; radius?: "rounded" | "full" }) {
  return (
    <Toggle.Root
      className={cn(
        "inline-flex items-center justify-center font-medium text-secondary transition-colors hover:bg-control data-[state=on]:bg-accent data-[state=on]:text-white",
        size === "small" ? "h-6 min-w-6 px-1.5 text-small" : "h-7 min-w-7 px-2",
        radius === "full" ? "rounded-full" : "rounded-md",
        className,
      )}
      {...props}
    />
  );
}

// ---------------------------------------------------------------------------
// Empty and error states

export function EmptyState({
  title,
  description,
  actions,
  icon,
  placement = "center",
  variant,
  className,
}: {
  title?: React.ReactNode;
  description?: React.ReactNode;
  actions?: React.ReactNode;
  icon?: React.ReactNode;
  placement?: "viewport" | "center" | "inline";
  variant?: string;
  className?: string;
}) {
  if (placement === "inline") {
    return (
      <div className={cn("px-2 py-1.5 text-small text-tertiary", className)}>
        {title ? <div className="font-medium text-secondary">{title}</div> : null}
        {description}
      </div>
    );
  }
  return (
    <div
      data-variant={variant}
      className={cn(
        "flex flex-col items-center justify-center gap-3 px-8 text-center",
        placement === "viewport" ? "min-h-[calc(100vh-8rem)]" : "h-full py-10",
        className,
      )}
    >
      {icon ? <div className="text-tertiary [&_svg]:size-8">{icon}</div> : null}
      <div className="flex max-w-sm flex-col gap-1">
        {title ? <Text variant="large-strong">{title}</Text> : null}
        {description ? (
          <Text as="p" color="secondary" className="text-balance">
            {description}
          </Text>
        ) : null}
      </div>
      {actions ? <div className="flex flex-col items-stretch gap-2">{actions}</div> : null}
    </div>
  );
}

export function ErrorBoundaryView({ error, reset }: { error: unknown; reset?: () => void }) {
  const message = error instanceof Error ? error.message : String(error);
  return (
    <div className="flex h-screen flex-col items-center justify-center gap-3 px-8 text-center">
      <div className="drag-region fixed top-0 right-0 left-0 h-13" />
      <Text variant="large-strong">Something went wrong</Text>
      <Text as="p" color="secondary" className="max-w-md select-text font-mono text-small">
        {message}
      </Text>
      {reset ? <Button onClick={reset}>Try Again</Button> : null}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Providers

export function TooltipProvider({ children }: { children: React.ReactNode }) {
  return <Tooltip.Provider delayDuration={600}>{children}</Tooltip.Provider>;
}

export function SimpleTooltip({ content, children }: { content: React.ReactNode; children: React.ReactNode }) {
  return (
    <Tooltip.Root>
      <Tooltip.Trigger asChild>{children}</Tooltip.Trigger>
      <Tooltip.Portal>
        <Tooltip.Content
          sideOffset={4}
          className="z-50 rounded-md bg-popover px-2 py-1 text-small text-primary shadow-[0_0_0_0.5px_rgb(0_0_0/0.15),0_4px_12px_rgb(0_0_0/0.15)] backdrop-blur-xl"
        >
          {content}
        </Tooltip.Content>
      </Tooltip.Portal>
    </Tooltip.Root>
  );
}

export function Toaster() {
  return (
    <Sonner
      position="bottom-right"
      toastOptions={{
        className:
          "!bg-popover !text-primary !border-0 !shadow-[0_0_0_0.5px_rgb(0_0_0/0.15),0_8px_24px_rgb(0_0_0/0.18)] !rounded-xl !text-regular backdrop-blur-xl",
      }}
    />
  );
}
