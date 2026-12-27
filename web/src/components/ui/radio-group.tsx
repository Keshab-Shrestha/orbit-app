import {
  Radio as SdkRadio,
  RadioGroup as SdkRadioGroup,
  RadioIndicator,
} from "@ui-sdk/react/radio";
import type * as React from "react";

import { type AllowUndefined, cn, withoutUndefined } from "~/lib/utils";

type SdkRadioGroupProps = React.ComponentProps<typeof SdkRadioGroup>;
type SdkValueChange = NonNullable<SdkRadioGroupProps["onValueChange"]>;

/** Behavior, ARIA and the form input come from UI SDK. */
function RadioGroup({
  className,
  onValueChange,
  ...props
}: AllowUndefined<Omit<SdkRadioGroupProps, "onValueChange" | "children">> & {
  readonly children?: React.ReactNode;
  /** Never called with `null`: callers have always received a string. */
  readonly onValueChange?: (value: string, details: Parameters<SdkValueChange>[1]) => void;
}) {
  return (
    <SdkRadioGroup
      className={cn("flex flex-col gap-3", className)}
      data-slot="radio-group"
      {...(onValueChange
        ? {
            onValueChange: (value: string | null, details: Parameters<SdkValueChange>[1]) => {
              if (value !== null) onValueChange(value, details);
            },
          }
        : {})}
      {...withoutUndefined(props)}
    />
  );
}

function Radio({ className, ...props }: Omit<React.ComponentProps<typeof SdkRadio>, "children">) {
  return (
    <SdkRadio
      className={cn(
        "relative inline-flex size-4.5 shrink-0 items-center justify-center rounded-full border border-input bg-background not-dark:bg-clip-padding not-dark:shadow-[inset_0_1px_2px_rgb(0_0_0/6%)] outline-none transition-shadow before:pointer-events-none before:absolute before:inset-0 before:rounded-full not-data-disabled:not-data-checked:not-aria-invalid:before:shadow-[0_1px_--theme(--color-black/4%)] focus-visible:outline-2 focus-visible:outline-solid focus-visible:-outline-offset-2 focus-visible:outline-ring aria-invalid:border-destructive/36 focus-visible:aria-invalid:border-destructive/64 focus-visible:aria-invalid:outline-destructive/48 data-disabled:opacity-64 sm:size-4 dark:not-data-checked:bg-input/32 dark:focus-visible:aria-invalid:outline-destructive/24 dark:not-data-disabled:not-data-checked:not-aria-invalid:before:shadow-[0_-1px_--theme(--color-white/6%)] [[data-disabled],[data-checked],[aria-invalid]]:shadow-none",
        className,
      )}
      data-slot="radio"
      {...props}
    >
      <RadioIndicator
        className="-inset-px absolute flex size-4.5 items-center justify-center rounded-full before:size-2 before:rounded-full before:bg-primary-foreground data-unchecked:hidden data-checked:bg-primary sm:size-4 sm:before:size-1.5 in-[[data-slot=radio]:focus-visible]:inset-shadow-[0_0_0_3px_var(--background)] in-[[data-slot=radio]:focus-visible]:outline-2 in-[[data-slot=radio]:focus-visible]:outline-solid in-[[data-slot=radio]:focus-visible]:-outline-offset-2 in-[[data-slot=radio]:focus-visible]:outline-inherit"
        data-slot="radio-indicator"
      />
    </SdkRadio>
  );
}

export { RadioGroup, Radio, Radio as RadioGroupItem };
