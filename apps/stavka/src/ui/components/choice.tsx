import { Select } from "@cloudflare/kumo/components/select";

/** One of a few fixed options, as a labelled select. */
export function Choice<Value extends string>(props: {
  readonly label: string;
  readonly value: Value;
  readonly options: ReadonlyArray<{ readonly value: Value; readonly label: string }>;
  readonly onChange: (value: Value) => void;
  readonly className?: string;
}) {
  return (
    <Select
      label={props.label}
      value={props.value}
      items={props.options.map((option) => ({ label: option.label, value: option.value }))}
      onValueChange={(next: unknown) => {
        const chosen = props.options.find((option) => option.value === next);
        if (chosen !== undefined) props.onChange(chosen.value);
      }}
      {...(props.className === undefined ? {} : { className: props.className })}
    >
      {props.options.map((option) => (
        <Select.Option key={option.value} value={option.value}>
          {option.label}
        </Select.Option>
      ))}
    </Select>
  );
}
