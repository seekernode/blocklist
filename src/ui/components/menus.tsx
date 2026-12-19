import * as React from "react";
import { Check, ChevronDown, CircleCheck, Ban, Pencil, Trash2 } from "lucide-react";
import { ContextMenu as ContextPrimitive, DropdownMenu as DropdownPrimitive, Select as SelectPrimitive } from "radix-ui";

import { cn } from "../utils";

const popover =
  "z-50 min-w-40 overflow-hidden rounded-lg bg-popover p-1 text-regular text-primary shadow-[0_0_0_0.5px_rgb(0_0_0/0.2),0_10px_30px_rgb(0_0_0/0.2)] backdrop-blur-2xl dark:shadow-[0_0_0_0.5px_rgb(255_255_255/0.15),0_10px_30px_rgb(0_0_0/0.5)]";

const item =
  "relative flex h-[22px] cursor-default select-none items-center gap-2 rounded-[5px] px-2 outline-none data-[disabled]:opacity-40 data-[highlighted]:bg-accent data-[highlighted]:text-white data-[highlighted]:[&_*]:text-white [&_svg:not([class*='size-'])]:size-3.5";

const label = "px-2 pt-1.5 pb-0.5 text-small font-semibold text-tertiary";
const separator = "mx-2 my-1 h-px bg-separator";

// ---------------------------------------------------------------------------
// Select (macOS pop-up button)

export const Select = SelectPrimitive.Root;
export const SelectGroup = SelectPrimitive.Group;

export function SelectValue(props: React.ComponentProps<typeof SelectPrimitive.Value>) {
  return <SelectPrimitive.Value {...props} />;
}

export const SelectTrigger = React.forwardRef<
  HTMLButtonElement,
  React.ComponentProps<typeof SelectPrimitive.Trigger> & { size?: "small" | "regular" }
>(function SelectTrigger({ className, children, size, ...props }, ref) {
  return (
    <SelectPrimitive.Trigger
      ref={ref}
      className={cn(
        "inline-flex items-center justify-between gap-1.5 rounded-md bg-white pr-1.5 pl-2.5 text-regular text-primary shadow-[0_0_0_0.5px_rgb(0_0_0/0.12),0_1px_1.5px_rgb(0_0_0/0.1)] outline-none disabled:opacity-40 data-[placeholder]:text-tertiary dark:bg-white/15 dark:shadow-[0_0_0_0.5px_rgb(255_255_255/0.08)]",
        size === "small" ? "h-6 text-small" : "h-7",
        className,
      )}
      {...props}
    >
      <span className="truncate">{children}</span>
      <SelectPrimitive.Icon asChild>
        <span className="flex size-4 items-center justify-center rounded-[4px] bg-accent text-white">
          <ChevronDown className="size-3" strokeWidth={2.5} />
        </span>
      </SelectPrimitive.Icon>
    </SelectPrimitive.Trigger>
  );
});

export function SelectContent({ className, children, ...props }: React.ComponentProps<typeof SelectPrimitive.Content>) {
  return (
    <SelectPrimitive.Portal>
      <SelectPrimitive.Content position="popper" sideOffset={4} className={cn(popover, "max-h-[var(--radix-select-content-available-height)] min-w-[var(--radix-select-trigger-width)]", className)} {...props}>
        <SelectPrimitive.Viewport>{children}</SelectPrimitive.Viewport>
      </SelectPrimitive.Content>
    </SelectPrimitive.Portal>
  );
}

export function SelectLabel({ className, ...props }: React.ComponentProps<typeof SelectPrimitive.Label>) {
  return <SelectPrimitive.Label className={cn(label, className)} {...props} />;
}

export function SelectItem({
  className,
  children,
  sublabel,
  ...props
}: React.ComponentProps<typeof SelectPrimitive.Item> & { sublabel?: React.ReactNode }) {
  return (
    <SelectPrimitive.Item className={cn(item, "h-auto min-h-[22px] py-0.5 pl-6", className)} {...props}>
      <SelectPrimitive.ItemIndicator className="absolute left-1.5 flex items-center">
        <Check className="size-3.5" strokeWidth={2.5} />
      </SelectPrimitive.ItemIndicator>
      <span className="flex min-w-0 flex-col">
        <SelectPrimitive.ItemText>{children}</SelectPrimitive.ItemText>
        {sublabel ? <span className="text-small text-tertiary">{sublabel}</span> : null}
      </span>
    </SelectPrimitive.Item>
  );
}

export function SelectSeparator({ className, ...props }: React.ComponentProps<typeof SelectPrimitive.Separator>) {
  return <SelectPrimitive.Separator className={cn(separator, className)} {...props} />;
}

// ---------------------------------------------------------------------------
// Dropdown menus

export const DropdownMenu = DropdownPrimitive.Root as React.FC<
  React.ComponentProps<typeof DropdownPrimitive.Root> & { disabled?: boolean }
>;
export const DropdownMenuTrigger = DropdownPrimitive.Trigger;

export function DropdownMenuContent({ className, sideOffset = 4, ...props }: React.ComponentProps<typeof DropdownPrimitive.Content>) {
  return (
    <DropdownPrimitive.Portal>
      <DropdownPrimitive.Content sideOffset={sideOffset} className={cn(popover, className)} {...props} />
    </DropdownPrimitive.Portal>
  );
}

export function DropdownMenuItem({ className, ...props }: React.ComponentProps<typeof DropdownPrimitive.Item>) {
  return <DropdownPrimitive.Item className={cn(item, className)} {...props} />;
}

export function DropdownMenuLabel({ className, ...props }: React.ComponentProps<typeof DropdownPrimitive.Label>) {
  return <DropdownPrimitive.Label className={cn(label, className)} {...props} />;
}

export function DropdownMenuSeparator({ className, ...props }: React.ComponentProps<typeof DropdownPrimitive.Separator>) {
  return <DropdownPrimitive.Separator className={cn(separator, className)} {...props} />;
}

export const DropdownMenuRadioGroup = DropdownPrimitive.RadioGroup;

export function DropdownMenuRadioItem({ className, children, ...props }: React.ComponentProps<typeof DropdownPrimitive.RadioItem>) {
  return (
    <DropdownPrimitive.RadioItem className={cn(item, "h-auto min-h-[22px] py-1 pl-6", className)} {...props}>
      <DropdownPrimitive.ItemIndicator className="absolute left-1.5 flex items-center">
        <Check className="size-3.5" strokeWidth={2.5} />
      </DropdownPrimitive.ItemIndicator>
      {children}
    </DropdownPrimitive.RadioItem>
  );
}

export const CustomDropdownMenu = DropdownPrimitive.Root;
export const CustomDropdownMenuTrigger = DropdownPrimitive.Trigger;
export const CustomDropdownMenuContent = DropdownMenuContent;
export const CustomDropdownMenuItem = DropdownMenuItem;
export const CustomDropdownMenuLabel = DropdownMenuLabel;
export const CustomDropdownMenuSeparator = DropdownMenuSeparator;
export const CustomDropdownMenuRadioGroup = DropdownMenuRadioGroup;
export const CustomDropdownMenuRadioItem = DropdownMenuRadioItem;

// ---------------------------------------------------------------------------
// Context menus

/** SF Symbol names the screens pass, drawn with the closest Lucide icon. */
const SYMBOLS: Record<string, React.ComponentType<{ className?: string }>> = {
  pencil: Pencil,
  trash: Trash2,
  nosign: Ban,
  "checkmark.circle": CircleCheck,
};

export const ContextMenu = ContextPrimitive.Root;
export const ContextMenuTrigger = ContextPrimitive.Trigger;

export function ContextMenuContent({ className, ...props }: React.ComponentProps<typeof ContextPrimitive.Content>) {
  return (
    <ContextPrimitive.Portal>
      <ContextPrimitive.Content className={cn(popover, className)} {...props} />
    </ContextPrimitive.Portal>
  );
}

export function ContextMenuItem({
  className,
  icon,
  color,
  children,
  ...props
}: Omit<React.ComponentProps<typeof ContextPrimitive.Item>, "color"> & {
  icon?: string | React.ReactNode;
  color?: "red" | "default";
}) {
  const Symbol = typeof icon === "string" ? SYMBOLS[icon] : null;
  return (
    <ContextPrimitive.Item className={cn(item, color === "red" && "text-support-red", className)} {...props}>
      {Symbol ? <Symbol className="size-3.5" /> : typeof icon === "string" ? null : icon}
      {children}
    </ContextPrimitive.Item>
  );
}

export function ContextMenuSeparator({ className, ...props }: React.ComponentProps<typeof ContextPrimitive.Separator>) {
  return <ContextPrimitive.Separator className={cn(separator, className)} {...props} />;
}
