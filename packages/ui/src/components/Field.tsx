import { useId, type ReactElement, type ReactNode } from 'react';

export interface TextFieldProps {
  label: string;
  value: string;
  onChange: (value: string) => void;
  /** Unit shown before the input (e.g. `$`). */
  prefix?: string;
  suffix?: string;
  inputMode?: 'numeric' | 'decimal';
  disabled?: boolean;
  invalid?: boolean;
  placeholder?: string;
  hint?: ReactNode;
}

/** Labelled controlled text input; forms keep the raw text so previews update on every keystroke. */
export function TextField(props: TextFieldProps): ReactElement {
  const id = useId();
  return (
    <div className="field-block">
      <label className="form-label" htmlFor={id}>
        {props.label}
      </label>
      <span className="affixed">
        {props.prefix !== undefined && <span className="affix">{props.prefix}</span>}
        <input
          id={id}
          className="field num"
          inputMode={props.inputMode ?? 'decimal'}
          value={props.value}
          disabled={props.disabled}
          placeholder={props.placeholder}
          aria-invalid={props.invalid === true ? true : undefined}
          autoComplete="off"
          onChange={(e) => {
            props.onChange(e.target.value);
          }}
        />
        {props.suffix !== undefined && <span className="affix">{props.suffix}</span>}
      </span>
      {props.hint !== undefined && <div className="field-hint">{props.hint}</div>}
    </div>
  );
}

export function SelectField(props: {
  label: string;
  children: (id: string) => ReactNode;
}): ReactElement {
  const id = useId();
  return (
    <div className="field-block">
      <label className="form-label" htmlFor={id}>
        {props.label}
      </label>
      {props.children(id)}
    </div>
  );
}
