import { useLayoutEffect } from "react";
import { useRouter } from "@tanstack/react-router";
import { bindActivityNavigation, syncActivity } from "./activity";

// Process shortcuts ask for a place from outside React. Workers and processes are in
// Settings > Diagnostics, and past runs have their own page. The address stays authoritative.
export function ActivityHost() {
  const router = useRouter();
  useLayoutEffect(() => {
    const sync = () => {
      const {pathname, hash} = router.state.location;
      const {machine, tab} = router.state.location.search as {machine?:unknown; tab?:unknown};
      const section = pathname === "/settings/about" && tab === "diagnostics" ? hash
        : pathname === "/orbit/work" && tab === "runs" ? "history" : null;
      syncActivity(section === null ? null : {section, machine:typeof machine==="string"?machine:null});
    };
    const unsubscribe = router.subscribe("onResolved",sync);
    const unbind = bindActivityNavigation(({section,machine}) => {
      const target = machine ? {machine} : {};
      if (section === "history") void router.navigate({to:"/orbit/work",search:{tab:"runs",...target}});
      else void router.navigate({to:"/settings/about",search:{tab:"diagnostics",...target},hash:section,
        replace:router.state.location.pathname==="/settings/about"});
    });
    sync();
    return () => { unsubscribe();unbind(); };
  },[router]);
  return null;
}
