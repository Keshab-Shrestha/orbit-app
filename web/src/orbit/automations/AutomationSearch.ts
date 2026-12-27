import { createContext } from "react";

// Shared across workflow and schedule views. Standalone schedules own their search.
export const AutomationSearch = createContext<{
  search: string;
  setSearch: (search: string) => void;
} | null>(null);
