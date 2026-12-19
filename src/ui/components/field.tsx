import * as React from "react";
import { Label } from "radix-ui";

import { cn } from "../utils";

type Orientation = "vertical" | "horizontal" | "responsive";

export function FieldSet({
  title,
  description,
  className,
  children,
  ...props
}: Omit<React.FieldsetHTMLAttributes<HTMLFieldSetElement>, "title"> & {
  title?: React.ReactNode;
  description?: React.ReactNode;
}) {
  const hasGroup = React.Children.toArray(children).some(
    (child) => React.isValidElement(child) && child.type === FieldGroup,
  );
  return (
    <fieldset className={cn("flex min-w-0 flex-col gap-2 border-0 p-0", className)} {...props}>
      {title || description ? (
        <div className="flex flex-col gap-0.5 px-3">
          {title ? <legend className="contents text-regular font-semibold text-primary">{title}</legend> : null}
          {description ? <FieldDescription>{description}</FieldDescription> : null}
        </div>
      ) : null}
      {title && !hasGroup ? <FieldGroup>{children}</FieldGroup> : children}
    </fieldset>
  );
}

/** Settings-style card: rows stacked on a well with hairlines between them. */
export function FieldGroup({ className, ...props }: React.HTMLAttributes<HTMLDivElement>) {
  return (
    <div
      data-field-group
      className={cn(
        "flex flex-col rounded-xl bg-well px-3 [&>*+*]:border-t [&>*+*]:border-separator",
        className,
      )}
      {...props}
    />
  );
}

export function FieldContent({ className, ...props }: React.HTMLAttributes<HTMLDivElement>) {
  return <div className={cn("flex min-w-0 flex-1 flex-col gap-0.5", className)} {...props} />;
}

export function FieldLabel({ className, ...props }: React.ComponentProps<typeof Label.Root>) {
  return <Label.Root className={cn("text-regular text-primary", className)} {...props} />;
}

export function FieldTitle({ className, ...props }: React.HTMLAttributes<HTMLDivElement>) {
  return <div className={cn("text-regular text-primary", className)} {...props} />;
}

export function FieldDescription({ className, ...props }: React.HTMLAttributes<HTMLParagraphElement>) {
  return (
    <p
      className={cn("max-w-[420px] text-small text-tertiary text-pretty [&_a]:underline", className)}
      {...props}
    />
  );
}

export function FieldError({ className, ...props }: React.HTMLAttributes<HTMLDivElement>) {
  return <div role="alert" className={cn("text-small text-support-red", className)} {...props} />;
}

export function Field({
  label,
  description,
  error,
  orientation,
  onClick,
  disabled,
  className,
  children,
  ...props
}: Omit<React.HTMLAttributes<HTMLElement>, "onClick"> & {
  label?: React.ReactNode;
  description?: React.ReactNode;
  error?: React.ReactNode;
  orientation?: Orientation;
  onClick?: React.MouseEventHandler<HTMLElement>;
  disabled?: boolean;
}) {
  const propsMode = label !== undefined || description !== undefined;
  const direction = orientation ?? (propsMode || onClick ? "horizontal" : "vertical");
  const horizontal = direction !== "vertical";

  const content = propsMode ? (
    <>
      <FieldContent>
        {label !== undefined ? <FieldTitle>{label}</FieldTitle> : null}
        {description ? <FieldDescription>{description}</FieldDescription> : null}
        {error ? <FieldError>{error}</FieldError> : null}
      </FieldContent>
      {children}
    </>
  ) : (
    children
  );

  const classes = cn(
    "flex min-h-11 w-full py-2.5 text-left",
    horizontal ? "flex-row items-center justify-between gap-4" : "flex-col gap-1.5",
    disabled && "opacity-50",
    className,
  );

  if (onClick) {
    return (
      <button
        type="button"
        role="button"
        disabled={disabled}
        onClick={onClick}
        className={cn(classes, "-mx-3 w-[calc(100%+1.5rem)] px-3 hover:bg-foreground-5 active:bg-foreground-10 first:rounded-t-xl last:rounded-b-xl")}
        {...props}
      >
        {content}
      </button>
    );
  }

  return (
    <div role="group" data-invalid={error ? true : undefined} className={classes} {...props}>
      {content}
    </div>
  );
}
