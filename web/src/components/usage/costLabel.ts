import { formatUsd } from "@orbit/shared/usageFormat";
type Price = {costUsd:number;records?:number;unpricedRecords?:number};
export function costLabel(value: Price | undefined, pending=false):string {
  if(!value || !value.records) return pending ? "Loading…" : "No activity";
  const missing = value.unpricedRecords ?? 0;
  if (missing >= value.records) return "Cost unavailable";
  const subtotal = formatUsd(value.costUsd);
  return subtotal + (missing ? " · "+(value.records-missing)+"/"+value.records+" priced" : "") + (pending ? " · partial" : "");
}
