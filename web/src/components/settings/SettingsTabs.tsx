import type { ComponentType } from "react";
import { AdvancedContent } from "./CategoryLayout";
import { SETTINGS_TABS, type SettingsPath } from "./settingsSections";

export function SettingsTabContent({section,panels}:{section:SettingsPath;panels:Readonly<Record<string,ComponentType>>}) {
  const [first,...rest]=SETTINGS_TABS[section]??[];
  const Main=first && panels[first.id];
  return <>
    {Main && <Main/>}
    <AdvancedContent>
      {rest.map(({id,label})=>{
        const Panel=panels[id];
        return Panel?<section key={id} tabIndex={-1} data-setting-panel={id} className="space-y-3">
          <h2 className="text-sm font-semibold">{label}</h2>
          <Panel/>
        </section>:null;
      })}
    </AdvancedContent>
  </>;
}
