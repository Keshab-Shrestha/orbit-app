import { useLayoutEffect } from "react";
import { useRouter } from "@tanstack/react-router";
import { bindActivityNavigation, syncActivity } from "./activity";

// Existing process shortcuts can request a destination from outside React.
// The URL remains authoritative, including Back, Forward and old Fleet links.
export function ActivityHost() {
  const router = useRouter();
  useLayoutEffect(() => {
    const sync = () => {
      const {pathname, hash, search} = router.state.location;
      const machine = (search as {machine?:unknown}).machine;
      syncActivity(pathname === "/orbit/fleet" ? {section:hash, machine:typeof machine==="string"?machine:null} : null);
    };
    const unsubscribe = router.subscribe("onResolved",sync);
    const unbind = bindActivityNavigation(({section,machine}) => {
      void router.navigate({to:"/orbit/fleet",search:machine?{machine}:{},hash:section,
        replace:router.state.location.pathname==="/orbit/fleet"});
    });
    sync();
    return () => { unsubscribe();unbind(); };
  },[router]);
  return null;
}
