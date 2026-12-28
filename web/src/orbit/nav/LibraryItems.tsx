import {
  createContext,
  useContext,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { ListSearch } from "./ContextList";
import { RailPane, RailRow } from "./RailPane";
import "./libraryItems.css";

export const LibraryRail = createContext(false);
export function useLibraryRail() {
  return useContext(LibraryRail);
}

type Entry = { readonly id: string; readonly name: string; readonly description?: string };
export function LibraryItems<T extends Entry>({
  label,
  items,
  active,
  pick,
  icon,
  detail,
  action,
  search,
  disabled = false,
}: {
  label: string;
  items: readonly T[];
  active?: string | null | undefined;
  pick: (item: T) => void;
  icon?: (item: T) => ReactNode;
  detail?: (item: T, index: number) => ReactNode;
  action?: ReactNode;
  search?: { value: string; set: (query: string) => void };
  disabled?: boolean;
}) {
  const [term, setTerm] = useState("");
  const list = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    list.current?.querySelector('[aria-current="true"]')?.scrollIntoView({ block: "nearest" });
  }, [active]);
  const value = search?.value ?? term;
  const needle = value.trim().toLowerCase();
  const rows = items
    .map((item, index) => ({ item, index }))
    .filter(
      ({ item }) =>
        search ||
        !needle ||
        [item.name, item.description].some((field) => field?.toLowerCase().includes(needle)),
    );
  return (
    <RailPane fallback={null}>
      <section className="library-items" aria-label={label}>
        <div className="library-items-heading">
          <span>{label}</span>
          <small>{rows.length}</small>
        </div>
        <ListSearch
          label={"Search " + label.toLowerCase()}
          value={value}
          onChange={search?.set ?? setTerm}
        />
        {action}
        <div
          ref={list}
          className="library-items-scroll"
          role="group"
          aria-label={label}
          inert={disabled}
        >
          {rows.map(({ item, index }) => (
            <RailRow
              key={item.id}
              title={item.name}
              icon={icon?.(item)}
              active={item.id === active}
              detail={detail?.(item, index)}
              onClick={() => pick(item)}
            >
              {item.name}
            </RailRow>
          ))}
          {!rows.length && (
            <p className="p-2 text-xs text-muted-foreground">
              {needle ? "No matches" : "No items yet"}
            </p>
          )}
        </div>
      </section>
    </RailPane>
  );
}
