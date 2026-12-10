import { CaretDownIcon } from "@phosphor-icons/react";
import { Field, FieldDescription, FieldError, FieldLabel } from "@ui-sdk/react/field";
import { Input } from "@ui-sdk/react/input";
import { SegmentedControl, SegmentedControlItem } from "@ui-sdk/react/segmented-control";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@ui-sdk/react/select";
import type { ComponentProps } from "react";

import { cn, label } from "./cn";

const control =
  "h-7 w-full min-w-0 rounded-sm border border-line-strong bg-sunken px-2 text-sm text-fg";

/** A labelled text input. `error` replaces the hint and marks the field invalid. */
export function TextField(
  props: Omit<
    ComponentProps<typeof Input>,
    "className" | "value" | "defaultValue" | "onChange" | "onValueChange"
  > & {
    readonly label: string;
    readonly value: string;
    readonly onChange: (value: string) => void;
    readonly error?: string | undefined;
    readonly hint?: string;
    readonly className?: string;
  },
) {
  const { label: text, value, onChange, error, hint, className, ...rest } = props;
  return (
    <Field
      {...(error === undefined ? {} : { invalid: true })}
      className={cn("flex min-w-0 flex-col gap-1", className)}
    >
      <FieldLabel className={label}>{text}</FieldLabel>
      <Input
        {...rest}
        value={value}
        onValueChange={(next) => onChange(next)}
        className={cn(control, "font-mono placeholder:text-fg-subtle data-invalid:border-bad")}
      />
      {error === undefined ? (
        hint === undefined ? null : (
          <FieldDescription className="m-0 text-xs text-fg-subtle">{hint}</FieldDescription>
        )
      ) : (
        <FieldError match className="text-xs text-bad">
          {error}
        </FieldError>
      )}
    </Field>
  );
}

interface Option<Value extends string> {
  readonly value: Value;
  readonly label: string;
}

/** One of a few fixed options, as a labelled select. */
export function Choice<Value extends string>(props: {
  readonly label: string;
  readonly value: Value;
  readonly options: ReadonlyArray<Option<Value>>;
  readonly onChange: (value: Value) => void;
  readonly className?: string;
}) {
  return (
    <Field className={cn("flex min-w-0 flex-col gap-1", props.className)}>
      <FieldLabel className={label}>{props.label}</FieldLabel>
      <Select<string>
        items={props.options.map((option) => ({ value: option.value, label: option.label }))}
        value={props.value}
        onValueChange={(next) => {
          const chosen = props.options.find((option) => option.value === next);
          if (chosen !== undefined) props.onChange(chosen.value);
        }}
      >
        <SelectTrigger
          className={cn(control, "flex cursor-pointer items-center justify-between gap-2")}
        >
          <SelectValue className="truncate" />
          <CaretDownIcon size={12} aria-hidden className="shrink-0 text-fg-subtle" />
        </SelectTrigger>
        <SelectContent
          sideOffset={4}
          className="max-h-(--available-height) min-w-(--anchor-width) overflow-auto rounded-sm border border-line-strong bg-raised p-1 text-sm text-fg shadow-overlay"
        >
          {props.options.map((option) => (
            <SelectItem
              key={option.value}
              value={option.value}
              className="flex h-7 cursor-pointer items-center rounded-xs px-2 whitespace-nowrap text-fg-muted data-highlighted:bg-hover data-highlighted:text-fg data-selected:text-fg"
            >
              {option.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </Field>
  );
}

/** One of two or three short options that are all worth seeing at once. */
export function Segmented<Value extends string>(props: {
  readonly label: string;
  readonly value: Value;
  readonly options: ReadonlyArray<Option<Value>>;
  readonly onChange: (value: Value) => void;
}) {
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <span className={label}>{props.label}</span>
      <SegmentedControl<string>
        aria-label={props.label}
        value={props.value}
        onValueChange={(next) => {
          const chosen = props.options.find((option) => option.value === next);
          if (chosen !== undefined) props.onChange(chosen.value);
        }}
        className="inline-flex h-7 w-fit items-center gap-0.5 rounded-sm border border-line bg-sunken p-0.5"
      >
        {props.options.map((option) => (
          <SegmentedControlItem key={option.value} value={option.value} className={segment}>
            {option.label}
          </SegmentedControlItem>
        ))}
      </SegmentedControl>
    </div>
  );
}

/** How a segment looks; tabs in a panel header share it. */
export const segment =
  "inline-flex h-5.5 cursor-pointer items-center gap-1.5 rounded-xs border-0 bg-transparent px-2 font-sans text-sm font-medium whitespace-nowrap text-fg-muted hover:text-fg data-checked:bg-hover data-checked:text-fg data-checked:inset-ring data-checked:inset-ring-line-strong data-selected:bg-hover data-selected:text-fg data-selected:inset-ring data-selected:inset-ring-line-strong";
