import { useState } from "react";

import { makeWindow } from "@orbit/shared/usageFormat";
import { useUsage } from "../../state/usage";
import { readUsagePagePreferences } from "../../components/usage/usagePagePreferences";
import { homeUsageOf } from "./homeUsage";

/**
 * The usage card numbers from the same summary as the Usage page: the sidecar RPC, window of 7 days (ADR-101). `null`
 * until an environment answers, and in a plain browser tab or a test with no environment. It reads the providers the
 * owner hid on the Usage page, so both pages show the same numbers.
 */
export function useHomeUsage() {
  const [window] = useState(() => makeWindow(7));
  const [hidden] = useState(() => new Set(readUsagePagePreferences().hiddenProviders));
  const { environments } = useUsage(window, null, hidden);
  return homeUsageOf(environments, hidden);
}
