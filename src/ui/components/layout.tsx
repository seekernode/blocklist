import * as React from "react";
import { ScrollArea as ScrollPrimitive } from "radix-ui";
import { ArrowDown } from "lucide-react";

import { cn } from "../utils";
import { Button, ButtonDefaults, Text } from "./primitives";

// ---------------------------------------------------------------------------
// SplitView

/** Which column a toolbar sits in; the sidebar's top toolbar clears the window controls. */
const ColumnContext = React.createContext<"sidebar" | "primary" | null>(null);

function readWidth(key: string | undefined, fallback: number): number {
  if (!key) return fallback;
  try {
    const stored = Number(localStorage.getItem(`split-view:${key}`));
    return Number.isFinite(stored) && stored > 0 ? stored : fallback;
  } catch {
    return fallback;
  }
}

/** Sidebar + primary column, with a draggable divider and the width remembered per `storageKey`. */
export function SplitView({
  sidebar,
  sidebarSize = { default: 220, min: 180, max: 320 },
  storageKey,
  className,
  children,
}: {
  sidebar?: React.ReactNode;
  sidebarSize?: { default: number; min: number; max: number };
  storageKey?: string;
  className?: string;
  children?: React.ReactNode;
}) {
  const [width, setWidth] = React.useState(() =>
    Math.min(sidebarSize.max, Math.max(sidebarSize.min, readWidth(storageKey, sidebarSize.default))),
  );

  const startResize = (event: React.PointerEvent) => {
    event.preventDefault();
    const startX = event.clientX;
    const startWidth = width;
    let latest = startWidth;
    const move = (moveEvent: PointerEvent) => {
      latest = Math.min(sidebarSize.max, Math.max(sidebarSize.min, startWidth + moveEvent.clientX - startX));
      setWidth(latest);
    };
    const up = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      if (storageKey) {
        try {
          localStorage.setItem(`split-view:${storageKey}`, String(latest));
        } catch {
          // Width is not remembered; nothing else depends on it.
        }
      }
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  };

  return (
    <div className={cn("flex h-full w-full overflow-hidden", className)}>
      {sidebar ? (
        <>
          <div data-column="sidebar" className="relative h-full shrink-0 bg-sidebar" style={{ width }}>
            <ColumnContext.Provider value="sidebar">{sidebar}</ColumnContext.Provider>
          </div>
          <div
            role="separator"
            aria-orientation="vertical"
            className="relative z-10 -mx-[3px] w-[7px] shrink-0 cursor-col-resize"
            onPointerDown={startResize}
          >
            <div className="absolute inset-y-0 left-[3px] w-px bg-separator" />
          </div>
        </>
      ) : null}
      <div data-column="primary" className="relative h-full min-w-0 flex-1 bg-background">
        <ColumnContext.Provider value="primary">{children}</ColumnContext.Provider>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Toolbar

export function Toolbar({
  position = "top",
  disableLayoutTransition: _disableLayoutTransition,
  className,
  children,
  ...props
}: React.HTMLAttributes<HTMLDivElement> & { position?: "top" | "bottom"; disableLayoutTransition?: boolean }) {
  const column = React.useContext(ColumnContext);
  return (
    <ButtonDefaults.Provider value={position === "top" ? { variant: "transparent" } : {}}>
      <div
        data-toolbar={position}
        className={cn(
          "flex w-full shrink-0 flex-col",
          position === "top" ? "drag-region min-h-13 justify-center px-4" : "px-3 pt-2 pb-3",
          position === "top" && column === "sidebar" && "pl-[84px]",
          className,
        )}
        {...props}
      >
        {position === "top" ? <div className="flex min-h-13 items-center gap-2">{children}</div> : children}
      </div>
    </ButtonDefaults.Provider>
  );
}

export function ToolbarRow({ className, ...props }: React.HTMLAttributes<HTMLDivElement>) {
  return <div className={cn("flex h-9 w-full items-center gap-2", className)} {...props} />;
}

export function ToolbarContent({ className, ...props }: React.HTMLAttributes<HTMLDivElement>) {
  return <div className={cn("flex min-w-0 flex-1 flex-col justify-center", className)} {...props} />;
}

export function ToolbarTitle({ className, children }: { className?: string; children?: React.ReactNode }) {
  return (
    <Text variant="large-strong" truncate className={className}>
      {children}
    </Text>
  );
}

export function ToolbarDescription({ className, children }: { className?: string; children?: React.ReactNode }) {
  return (
    <Text variant="small" color="secondary" truncate className={cn("tabular-nums", className)}>
      {children}
    </Text>
  );
}

export function ToolbarActions({ className, ...props }: React.HTMLAttributes<HTMLDivElement>) {
  return <div className={cn("no-drag flex shrink-0 items-center gap-1", className)} {...props} />;
}

// ---------------------------------------------------------------------------
// ScrollArea

export const ScrollArea = React.forwardRef<
  HTMLDivElement,
  {
    title?: React.ReactNode;
    subtitle?: React.ReactNode;
    actions?: React.ReactNode;
    leading?: React.ReactNode;
    toolbar?: React.ReactNode;
    footer?: React.ReactNode;
    className?: string;
    viewportClassName?: string;
    fadeEdges?: boolean;
    autoScrollToBottom?: boolean;
    showScrollToBottomButton?: boolean;
    children?: React.ReactNode;
  }
>(function ScrollArea(
  { title, subtitle, actions, leading, toolbar, footer, className, viewportClassName, autoScrollToBottom, showScrollToBottomButton, children },
  ref,
) {
  const viewportRef = React.useRef<HTMLDivElement | null>(null);
  // The router restores scroll by element; a fresh id per mount means a new
  // screen opens at the top instead of inheriting the last screen's offset.
  const restorationId = React.useId();
  const atBottom = React.useRef(true);
  const [showJump, setShowJump] = React.useState(false);

  const setRefs = (node: HTMLDivElement | null) => {
    viewportRef.current = node;
    if (typeof ref === "function") ref(node);
    else if (ref) ref.current = node;
  };

  const header =
    toolbar ??
    (title !== undefined || actions || leading ? (
      <Toolbar>
        {leading ? <ToolbarActions>{leading}</ToolbarActions> : null}
        <ToolbarContent>
          <ToolbarTitle>{title}</ToolbarTitle>
          {subtitle ? <ToolbarDescription>{subtitle}</ToolbarDescription> : null}
        </ToolbarContent>
        {actions ? <ToolbarActions>{actions}</ToolbarActions> : null}
      </Toolbar>
    ) : null);

  React.useLayoutEffect(() => {
    if (!autoScrollToBottom) return;
    const viewport = viewportRef.current;
    if (!viewport) return;
    const content = viewport.firstElementChild;
    if (!content) return;
    const observer = new ResizeObserver(() => {
      if (atBottom.current) viewport.scrollTop = viewport.scrollHeight;
    });
    observer.observe(content);
    viewport.scrollTop = viewport.scrollHeight;
    return () => observer.disconnect();
  }, [autoScrollToBottom]);

  return (
    <div className={cn("relative flex flex-col overflow-hidden", className)}>
      {header}
      <ScrollPrimitive.Root type="scroll" className="relative min-h-0 flex-1 overflow-hidden">
        <ScrollPrimitive.Viewport
          ref={setRefs}
          data-scroll-restoration-id={restorationId}
          className={cn("h-full w-full", viewportClassName)}
          onScroll={(event) => {
            const el = event.currentTarget;
            const bottom = el.scrollHeight - el.scrollTop - el.clientHeight < 24;
            atBottom.current = bottom;
            if (showScrollToBottomButton) setShowJump(!bottom);
          }}
        >
          {children}
        </ScrollPrimitive.Viewport>
        <ScrollPrimitive.Scrollbar orientation="vertical" className="flex w-2.5 touch-none p-0.5 select-none">
          <ScrollPrimitive.Thumb className="relative flex-1 rounded-full bg-foreground-20" />
        </ScrollPrimitive.Scrollbar>
        {showScrollToBottomButton && showJump ? (
          <Button
            iconOnly
            aria-label="Scroll to bottom"
            className="absolute bottom-3 left-1/2 -translate-x-1/2 rounded-full"
            onClick={() => {
              const viewport = viewportRef.current;
              if (viewport) viewport.scrollTo({ top: viewport.scrollHeight, behavior: "smooth" });
            }}
          >
            <ArrowDown />
          </Button>
        ) : null}
      </ScrollPrimitive.Root>
      {footer ? <div className="shrink-0">{footer}</div> : null}
    </div>
  );
});

// ---------------------------------------------------------------------------
// Sidebar

export function Sidebar({
  actions,
  toolbar,
  footer,
  className,
  children,
}: {
  actions?: React.ReactNode;
  toolbar?: React.ReactNode;
  footer?: React.ReactNode;
  className?: string;
  children?: React.ReactNode;
}) {
  return (
    <div className={cn("flex h-full flex-col", className)}>
      {toolbar ?? (
        <Toolbar>
          <div className="flex-1" />
          {actions ? (
            <ButtonDefaults.Provider value={{ variant: "transparent", size: "regular" }}>
              <ToolbarActions>{actions}</ToolbarActions>
            </ButtonDefaults.Provider>
          ) : null}
        </Toolbar>
      )}
      <div className="min-h-0 flex-1 overflow-y-auto px-2.5 pb-2">{children}</div>
      {footer}
    </div>
  );
}

export function SidebarFooter({ className, ...props }: React.HTMLAttributes<HTMLDivElement>) {
  return <div className={cn("shrink-0 px-2.5 pt-1 pb-2.5", className)} {...props} />;
}

interface SidebarSelection {
  selectedKey: string | null;
  select: (item: unknown) => void;
  keyOf: (item: unknown) => string;
}

const SidebarSelectionContext = React.createContext<SidebarSelection | null>(null);

export function SidebarList<T>({
  items,
  selectedItem,
  onSelectedItemChange,
  getItemKey,
  className,
  children,
}: {
  items?: T[];
  selectedItem?: T | null;
  onSelectedItemChange?: (item: T) => void;
  getItemKey?: (item: T) => string;
  className?: string;
  children?: React.ReactNode;
}) {
  const managed = items && onSelectedItemChange && getItemKey && selectedItem !== undefined;
  const value = React.useMemo<SidebarSelection | null>(
    () =>
      managed
        ? {
            selectedKey: selectedItem ? getItemKey(selectedItem) : null,
            select: (item) => onSelectedItemChange(item as T),
            keyOf: (item) => getItemKey(item as T),
          }
        : null,
    [managed, selectedItem, getItemKey, onSelectedItemChange],
  );
  return (
    <SidebarSelectionContext.Provider value={value}>
      <div role={managed ? "listbox" : undefined} className={cn("flex flex-col gap-px", className)}>
        {children}
      </div>
    </SidebarSelectionContext.Provider>
  );
}

export function SidebarListGroup({
  title,
  actions,
  className,
  children,
}: {
  title?: React.ReactNode;
  actions?: React.ReactNode;
  className?: string;
  children?: React.ReactNode;
}) {
  return (
    <div className={cn("mt-3 flex flex-col gap-px", className)}>
      {title ? (
        <div className="flex h-6 items-center justify-between px-2">
          <h2 className="text-small font-semibold text-tertiary">{title}</h2>
          {actions}
        </div>
      ) : null}
      {children}
    </div>
  );
}

export function SidebarListItem<T>({
  item,
  selected,
  onClick,
  icon,
  title,
  subtitle,
  accessory,
  className,
  children,
}: {
  item?: T;
  selected?: boolean;
  onClick?: () => void;
  icon?: React.ReactNode;
  title?: React.ReactNode;
  subtitle?: React.ReactNode;
  accessory?: React.ReactNode;
  className?: string;
  children?: React.ReactNode;
}) {
  const selection = React.useContext(SidebarSelectionContext);
  const isSelected = selection && item !== undefined ? selection.keyOf(item) === selection.selectedKey : (selected ?? false);

  return (
    <button
      type="button"
      role={selection ? "option" : undefined}
      aria-selected={isSelected}
      onClick={() => {
        if (selection && item !== undefined) selection.select(item);
        onClick?.();
      }}
      className={cn(
        "flex w-full min-w-0 items-center gap-2 rounded-md px-2 text-left text-regular text-primary outline-none",
        subtitle ? "py-1" : "h-7",
        isSelected ? "bg-foreground-10" : "hover:bg-foreground-5",
        "[&>svg]:size-4 [&>svg]:text-accent",
        className,
      )}
    >
      {title !== undefined ? (
        <>
          {icon ? <span className="flex size-5 shrink-0 items-center justify-center text-accent [&_svg:not([class*='size-'])]:size-4">{icon}</span> : null}
          <span className="flex min-w-0 flex-1 flex-col">
            <span className="truncate">{title}</span>
            {subtitle ? <span className="truncate text-small text-tertiary">{subtitle}</span> : null}
          </span>
          {accessory !== undefined && accessory !== null ? (
            <span className="ml-auto flex shrink-0 items-center gap-1 text-small text-tertiary tabular-nums">{accessory}</span>
          ) : null}
        </>
      ) : (
        children
      )}
    </button>
  );
}

// ---------------------------------------------------------------------------
// List

interface ListContextValue {
  selectedKey: string | null;
  selectable: boolean;
  select: (item: unknown) => void;
  keyOf: (item: unknown) => string;
}

const ListContext = React.createContext<ListContextValue | null>(null);

function ListRoot<T>({
  items,
  getItemKey,
  selectedItem,
  onSelectedItemChange,
  className,
  children,
  ...props
}: Omit<React.HTMLAttributes<HTMLDivElement>, "children"> & {
  items: T[];
  getItemKey: (item: T) => string;
  selectedItem?: T | null;
  onSelectedItemChange?: (item: T | null) => void;
  children?: React.ReactNode;
}) {
  const selectable = selectedItem !== undefined && onSelectedItemChange !== undefined;
  const selectedKey = selectedItem ? getItemKey(selectedItem) : null;
  const value = React.useMemo<ListContextValue>(
    () => ({
      selectedKey,
      selectable,
      select: (item) => onSelectedItemChange?.(item as T),
      keyOf: (item) => getItemKey(item as T),
    }),
    [selectedKey, selectable, onSelectedItemChange, getItemKey],
  );

  const onKeyDown = (event: React.KeyboardEvent) => {
    if (!selectable || items.length === 0) return;
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    event.preventDefault();
    const index = selectedKey === null ? -1 : items.findIndex((item) => getItemKey(item) === selectedKey);
    const next = event.key === "ArrowDown" ? Math.min(items.length - 1, index + 1) : Math.max(0, index - 1);
    onSelectedItemChange?.(items[next]);
  };

  return (
    <ListContext.Provider value={value}>
      <div
        role={selectable ? "listbox" : "list"}
        tabIndex={selectable ? 0 : undefined}
        onKeyDown={onKeyDown}
        className={cn("flex flex-col gap-px outline-none", className)}
        {...props}
      >
        {children}
      </div>
    </ListContext.Provider>
  );
}

const INTERACTIVE = "button, a, input, textarea, select, [role=button], [role=switch], [role=checkbox]";

const ListItem = React.forwardRef<
  HTMLDivElement,
  Omit<React.HTMLAttributes<HTMLDivElement>, "onClick"> & {
    item: unknown;
    onClick?: (item: never) => void;
  }
>(function ListItem({ item, onClick, className, children, ...props }, ref) {
  const list = React.useContext(ListContext);
  const selected = list !== null && list.selectable && list.keyOf(item) === list.selectedKey;
  const nodeRef = React.useRef<HTMLDivElement | null>(null);

  React.useEffect(() => {
    if (selected) nodeRef.current?.scrollIntoView({ block: "nearest" });
  }, [selected]);

  return (
    <div
      ref={(node) => {
        nodeRef.current = node;
        if (typeof ref === "function") ref(node);
        else if (ref) ref.current = node;
      }}
      role={list?.selectable ? "option" : "listitem"}
      aria-selected={list?.selectable ? selected : undefined}
      data-selected={selected || undefined}
      onPointerDown={(event) => {
        props.onPointerDown?.(event);
        if (event.button !== 0 || !list?.selectable) return;
        if ((event.target as HTMLElement).closest(INTERACTIVE)) return;
        list.select(item);
      }}
      onClick={(event) => {
        if ((event.target as HTMLElement).closest(INTERACTIVE)) return;
        (onClick as ((item: unknown) => void) | undefined)?.(item);
      }}
      className={cn(
        "group/item flex min-h-11 items-center gap-3 rounded-lg px-2 py-1.5",
        (onClick || list?.selectable) && "hover:bg-foreground-5",
        selected && "bg-accent text-white hover:bg-accent [&_*]:!text-white",
        className,
      )}
      {...props}
    >
      {children}
    </div>
  );
});

function ListItemIcon({
  src,
  alt,
  className,
  children,
  ...props
}: React.ImgHTMLAttributes<HTMLImageElement> & { children?: React.ReactNode }) {
  if (src !== undefined) {
    return <img src={src} alt={alt ?? ""} className={cn("size-8 shrink-0 object-contain", className)} {...props} />;
  }
  return <div className={cn("flex size-8 shrink-0 items-center justify-center", className)}>{children}</div>;
}

function ListItemContent({ className, ...props }: React.HTMLAttributes<HTMLDivElement>) {
  return <div className={cn("flex min-w-0 flex-1 flex-col", className)} {...props} />;
}

function ListItemTitle({ className, children }: { className?: string; children?: React.ReactNode }) {
  return (
    <Text as="h2" variant="strong" className={cn("line-clamp-1 font-medium", className)}>
      {children}
    </Text>
  );
}

function ListItemDescription({ className, children }: { className?: string; children?: React.ReactNode }) {
  return (
    <Text as="p" variant="small" color="secondary" className={cn("line-clamp-2", className)}>
      {children}
    </Text>
  );
}

function ListItemAccessory({ className, ...props }: React.HTMLAttributes<HTMLDivElement>) {
  return <div className={cn("flex shrink-0 items-center gap-1 text-tertiary", className)} {...props} />;
}

export const List = {
  Root: ListRoot,
  Item: ListItem,
  ItemIcon: ListItemIcon,
  ItemContent: ListItemContent,
  ItemTitle: ListItemTitle,
  ItemDescription: ListItemDescription,
  ItemAccessory: ListItemAccessory,
};
