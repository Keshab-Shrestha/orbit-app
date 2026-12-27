import { useVoiceActions } from "../../orbit/voice/voiceActions";
import { Tabs as SdkTabs, TabsIndicator, TabsList, TabsTab } from "@ui-sdk/react/tabs";

import { cn } from "~/lib/utils";

export interface TabItem<T extends string> {
  readonly id: T;
  readonly label: string;
  readonly count?: number;
}

/**
 * A row of tabs. Each tab has the id `tab-<id>`. With `panels`, the caller renders
 * the panel with `role="tabpanel"`, `id="panel-<id>"` and `aria-labelledby="tab-<id>"`.
 * Arrow keys, Home and End move the selection and the focus (behavior from UI SDK).
 */
function Tabs<T extends string>({
  items,
  value,
  onChange,
  label,
  className,
  panels = false,
}: {
  readonly items: ReadonlyArray<TabItem<T>>;
  readonly value: T;
  readonly onChange: (id: T) => void;
  readonly label: string;
  readonly className?: string;
  /** Set it when the caller renders a panel with the id `panel-<id>`. */
  readonly panels?: boolean;
}) {
  useVoiceActions(items.map(item => ({
    phrases: ["select " + label + " " + item.id, "switch to " + item.id + " tab", "select tab " + item.label.replace(/\s*\(\d+\)$/, "")],
    run: () => { onChange(item.id); return label + ". " + item.label; },
  })));
  return (
    <SdkTabs<T>
      value={value}
      onValueChange={(next) => {
        if (next !== null) onChange(next);
      }}
    >
      <TabsList
        aria-label={label}
        data-slot="tabs"
        className={cn(
          "relative isolate inline-flex w-fit max-w-full flex-wrap items-center gap-1 rounded-[11px] border border-border/60 bg-muted/70 p-1",
          className,
        )}
      >
        <TabsIndicator
          aria-hidden="true"
          className="pointer-events-none absolute top-0 left-0 [transform:translate(var(--active-tab-left),var(--active-tab-top))] h-(--active-tab-height) w-(--active-tab-width) rounded-[8px] bg-card shadow-xs ring-1 ring-border motion-safe:transition-transform motion-safe:duration-(--motion-sidebar) motion-safe:ease-(--motion-ease-pane) data-[activation-direction=none]:transition-none"
        />
        {items.map((item) => (
          <TabsTab
            key={item.id}
            value={item.id}
            id={`tab-${item.id}`}
            aria-controls={panels ? `panel-${item.id}` : undefined}
            data-slot="tab"
            className="relative inline-flex h-7 cursor-pointer items-center rounded-[8px] px-3 text-sm text-muted-foreground outline-none transition-[background-color,color,box-shadow,transform] duration-150 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring motion-safe:active:scale-[0.97] data-[selected]:font-medium data-[selected]:text-foreground"
          >
            {item.label}
            {item.count === undefined ? null : (
              <span className="ml-1.5 rounded-full bg-foreground/[0.06] px-1.5 py-0.5 text-2xs leading-none text-muted-foreground tabular-nums">
                {item.count}
              </span>
            )}
          </TabsTab>
        ))}
      </TabsList>
    </SdkTabs>
  );
}

export { Tabs };
