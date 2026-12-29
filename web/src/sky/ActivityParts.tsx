import { AuthDiagnosticsReadScope, type EnvironmentId } from "@orbit/contracts";
import { useState, type ReactNode } from "react";
import { useMacReading } from "../components/settings/MacResourcePanel";
import { formatBytes } from "../lib/formatBytes";
import { nativeResourceSample, useResourceTelemetry } from "../lib/resourceTelemetryState";
import { useEnvironmentScope } from "../state/session";

/** A closed section. Its content starts to read data when the owner opens it for the first time. */
export function More({ title, hint, children }: { readonly title: string; readonly hint: string; readonly children: ReactNode }) {
  const [wasOpen, setWasOpen] = useState(false);
  return (
    <details onToggle={(event) => event.currentTarget.open && setWasOpen(true)}>
      <summary><strong>{title}</strong><span>{hint}</span></summary>
      {wasOpen && <div>{children}</div>}
    </details>
  );
}

type Dial = { readonly name: string; readonly value: string; readonly part?: number | null };

/** One line of machine readings. It opens to the full panels. */
export function Instruments({ id, isMac, label, children }: {
  readonly id: EnvironmentId | null;
  readonly isMac: boolean;
  readonly label: string | undefined;
  readonly children: ReactNode;
}) {
  const canRead = useEnvironmentScope(id, AuthDiagnosticsReadScope);
  const { report, error } = useMacReading(isMac && !!id && canRead);
  const telemetry = useResourceTelemetry(id);
  const orbit = nativeResourceSample(telemetry.data) === null ? undefined : telemetry.data?.groups.allOrbit;
  const mac = report && !report.stale && !error ? report : null;
  const disk = mac?.volumes.find((volume) => volume.root === "/");
  const dials: Dial[] = [
    ...(mac ? [
      { name: "CPU", value: mac.percent === null ? "Sampling" : mac.percent + "%", part: mac.percent === null ? null : mac.percent / 100 },
      { name: "Memory free", value: mac.available === null ? "Unknown" : formatBytes(mac.available), part: mac.available === null ? null : mac.available / mac.total },
      ...(disk?.free ? [{ name: "Disk free", value: formatBytes(disk.free), part: disk.total ? disk.free / disk.total : null }] : []),
      { name: "Active agents", value: mac.runs.active + " of " + mac.limit, part: mac.limit ? mac.runs.active / mac.limit : null },
    ] : []),
    ...(orbit ? [
      { name: "Orbit CPU", value: orbit.currentCpuPercent.toFixed(1) + "%" },
      { name: "Orbit memory", value: formatBytes(orbit.currentRssBytes) },
      { name: "Processes", value: String(orbit.processCount) },
    ] : []),
  ];
  const pressure = mac && mac.level !== "normal" ? mac.level[0]?.toUpperCase() + mac.level.slice(1) + " pressure" : null;
  return (
    <details className="act-tools">
      <summary>
        <strong>{label ?? "Machine"}</strong>
        {pressure && <span data-warn="">{pressure}</span>}
        {dials.map((dial) => (
          <span key={dial.name} className="act-dial">
            <small>{dial.name}</small> <b>{dial.value}</b>
            {typeof dial.part === "number" && <i aria-hidden><i style={{ scale: Math.min(1, Math.max(0, dial.part)) + " 1" }} /></i>}
          </span>
        ))}
        {dials.length === 0 && <span className="act-dial"><small>{id ? "Readings are not available" : "Not connected"}</small></span>}
        <span className="act-open">Resources and storage</span>
      </summary>
      <div>{children}</div>
    </details>
  );
}
