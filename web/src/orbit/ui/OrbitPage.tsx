import { useLayoutEffect,useRef,type ReactNode } from "react";

import { ORBIT_PAGES } from "../orbitPages";
import { workspaceAreaProps } from "../../lib/workspaceFocus";
import { SidebarInset } from "../../components/ui/sidebar";
import { RouteSurface, RouteSurfaceHeader, RouteTitle, RouteToolbar } from "../../synara/RouteSurface";
import "../orbit.css";
import {macDesktop} from "../../lib/macDefaults";
import {ReviewPanel} from "./ReviewPanel";
import { setRailSlot } from "../nav/RailPane";
import { useMediaQuery } from "../../hooks/useMediaQuery";
import "./pageList.css";
import { useListMotion } from "../../motion/listMotion";

export type OrbitPageWidth = "narrow" | "wide" | "full";

const offsets=new Map<string,number>();

function usePagePosition(id:string|undefined){
 const ref=useRef<HTMLDivElement>(null);
 useLayoutEffect(()=>{
  const el=ref.current;
  if(!el || !id || location.hash) return;
  const key=id+location.search;
  const offset=offsets.get(key) ?? 0;
  const observer=new ResizeObserver(()=>{
   if(!offset) return;
   el.scrollTo({top:offset,behavior:"instant"});
   if(el.scrollTop>=offset-1) observer.disconnect();
  });
  if(offset && el.firstElementChild) observer.observe(el.firstElementChild);
  const cancel=()=>observer.disconnect();
  el.addEventListener("wheel",cancel);
  el.addEventListener("pointerdown",cancel);
  return ()=>{
   cancel();
   el.removeEventListener("wheel",cancel);
   el.removeEventListener("pointerdown",cancel);
   offsets.delete(key);
   offsets.set(key,el.scrollTop);
   if(offsets.size>80)offsets.delete(offsets.keys().next().value!);
  };
 },[id]);
 return ref;
}

export interface OrbitPageProps {
  /** Page title. One h1 per page. */
  readonly title: string;
  /** One sentence that says what the page is for. */
  readonly description?: string;
  /** Right side of the top bar: buttons and filters. */
  readonly toolbar?: ReactNode;
  /** Tab bar under the top bar, above the description. */
  readonly tabs?: ReactNode;
  /** Short id for the test hooks and the focus area (for example "agents"). */
  readonly pageId?: string;
  /** Kept for old callers. Every page fills its width and starts at the same left edge as its title. */
  readonly width?: OrbitPageWidth;
  /** Fills the rest of the page height, full width (an endless canvas). `children` then shrink to the top. */
  readonly canvas?: ReactNode;
  readonly fullBleed?: boolean;
  /** A column on the left for the list of the page. A phone has no column. */
  readonly list?: boolean;
  readonly children: ReactNode;
}

/** Shell of every Orbit page: top bar with title and toolbar, then a scrolling column. */
export function OrbitPage({ title, description, toolbar, tabs, pageId, canvas, fullBleed, list, children }: OrbitPageProps) {
  const phone = useMediaQuery("(max-width: 767px)");
  const scroll = usePagePosition(pageId);
  const page = useRef<HTMLElement>(null);
  useListMotion(page);
  const Icon = ORBIT_PAGES.find((page) => page.id === pageId)?.icon;
  const area = workspaceAreaProps("home", 1, title);
  return (
    <SidebarInset
      ref={page}
      {...area}
      role="main"
      data-orbit-page={pageId}
      data-review-host={macDesktop?"":undefined}
      className="h-dvh min-h-0 overflow-hidden overscroll-y-none text-[var(--orbit-fg)]"
    >
      <RouteSurface>
        {fullBleed ? <>
          {toolbar ? <RouteSurfaceHeader>
            <RouteTitle title={title} description={description} />
            <RouteToolbar>{toolbar}</RouteToolbar>
          </RouteSurfaceHeader> : <h1 className="sr-only">{title}</h1>}
          <div className="relative min-h-0 flex-1 overflow-hidden">{children}</div>
        </> : <>
        <RouteSurfaceHeader>
          <RouteTitle title={title} icon={Icon} description={description} />
          {toolbar && <RouteToolbar>{toolbar}</RouteToolbar>}
        </RouteSurfaceHeader>
        <div className="flex min-h-0 flex-1">
        {list && !phone && <aside ref={setRailSlot} className="page-list" aria-label={title + " list"} />}
        <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        <div ref={scroll} className={`min-h-0 overflow-y-auto overscroll-contain [scrollbar-gutter:stable] px-(--workspace-gutter) pt-(--section-gap) ${canvas ? "max-h-[40%] flex-none pb-3" : "flex-1 pb-(--workspace-gutter)"}`}>
          <div className={"orbit-page-enter flex w-full max-w-[1920px] flex-col gap-(--section-gap)"}>
            {tabs}
            {children}
          </div>
        </div>
        {canvas ? <div className="min-h-0 flex-1">{canvas}</div> : null}
        </div>
        </div>
        </>}
      </RouteSurface>
      {macDesktop&&<ReviewPanel/>}
    </SidebarInset>
  );
}
