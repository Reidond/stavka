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

/** The border is stronger than a hairline: it is what shows where a field is (3:1 at least, in a panel and in a dialog). */
const control =
  "h-7 w-full min-w-0 rounded-sm border border-fg-subtle/70 bg-sunken px-2 text-sm text-fg";

/**
 * A labelled control. `relative`, because the controls keep a hidden native
 * input for forms that is `position: absolute`: without a positioned ancestor
 * it is laid out against the document, outside every scrolling pane, and makes
 * the document itself scrollable wherever a pane's content is taller than the
 * window. Positioned here, it stays inside the pane that holds the field.
 */
export const field = "relative flex min-w-0 flex-col gap-1";

const item =
  "flex cursor-pointer rounded-xs px-2 text-fg-muted data-highlighted:bg-hover data-highlighted:text-fg data-selected:text-fg";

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
    <Field {...(error === undefined ? {} : { invalid: true })} className={cn(field, className)}>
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

/** An option of a select that says more than its name. */
interface DescribedOption<Value extends string> extends Option<Value> {
  /** One line under the name, in the list. */
  readonly description?: string;
  /** A short fact beside the name, in the list and in the closed select. */
  readonly aside?: string;
}

/**
 * One of a few fixed options, as a labelled select. An option with a
 * `description` takes two lines in the list: its name with its `aside`, then
 * the description.
 */
export function Choice<Value extends string>(props: {
  readonly label: string;
  readonly value: Value;
  readonly options: ReadonlyArray<DescribedOption<Value>>;
  readonly onChange: (value: Value) => void;
  readonly className?: string;
}) {
  return (
    <Field className={cn(field, props.className)}>
      <FieldLabel className={label}>{props.label}</FieldLabel>
      <Select<string>
        items={props.options.map((option) => ({
          value: option.value,
          label: option.aside === undefined ? option.label : `${option.label} · ${option.aside}`,
        }))}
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
          className="max-h-(--available-height) max-w-[calc(100vw-1rem)] min-w-(--anchor-width) overflow-auto rounded-sm border border-line-strong bg-raised p-1 text-sm text-fg shadow-overlay"
        >
          {props.options.map((option) =>
            option.description === undefined ? (
              <SelectItem
                key={option.value}
                value={option.value}
                className={cn(item, "h-7 items-center whitespace-nowrap")}
              >
                {option.label}
              </SelectItem>
            ) : (
              <SelectItem
                key={option.value}
                value={option.value}
                className={cn(item, "flex-col gap-0.5 py-1.5")}
              >
                <span className="flex items-baseline justify-between gap-4 whitespace-nowrap">
                  <span className="font-mono font-medium text-fg">{option.label}</span>
                  {option.aside === undefined ? null : (
                    <span className="text-xs text-fg-subtle">{option.aside}</span>
                  )}
                </span>
                <span className="text-xs text-fg-subtle">{option.description}</span>
              </SelectItem>
            ),
          )}
        </SelectContent>
      </Select>
    </Field>
  );
}

/** One of a few short options that are all worth seeing at once. */
export function Segmented<Value extends string>(props: {
  readonly label: string;
  readonly value: Value;
  readonly options: ReadonlyArray<Option<Value>>;
  readonly onChange: (value: Value) => void;
  /** Leaves the label to a screen reader, where the options say enough by themselves. */
  readonly labelHidden?: boolean;
}) {
  return (
    <div className={field}>
      {props.labelHidden === true ? null : <span className={label}>{props.label}</span>}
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

/** How a segment looks; tabs in a panel header share it. The ring is what shows the chosen one (3:1 at least). */
export const segment =
  "inline-flex h-5.5 cursor-pointer items-center gap-1.5 rounded-xs border-0 bg-transparent px-2 font-sans text-sm font-medium whitespace-nowrap text-fg-muted hover:text-fg data-checked:bg-hover data-checked:text-fg data-checked:inset-ring data-checked:inset-ring-fg-subtle data-selected:bg-hover data-selected:text-fg data-selected:inset-ring data-selected:inset-ring-fg-subtle";
