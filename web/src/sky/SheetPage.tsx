import { createContext, useContext } from "react";
import { OrbitPage, type OrbitPageProps } from "../orbit/ui";

/** Set inside a side sheet of the Library shelf. The page then leaves out its title bar, and for one item also its lists. */
export const InSheet = createContext<"page" | "item" | null>(null);
export const useInSheet = () => useContext(InSheet);
export const useItemSheet = () => useContext(InSheet) === "item";

/** An Orbit page, or only its content when a side sheet shows it. */
export function SheetPage(props: OrbitPageProps) {
  if (!useInSheet()) return <OrbitPage {...props} />;
  return (
    <div className="sheet-page">
      {props.toolbar && <div className="sheet-tools">{props.toolbar}</div>}
      {props.children}
    </div>
  );
}
