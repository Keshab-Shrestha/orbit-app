import { useEffect, useMemo, useRef, useState } from "react";

import type { AppsApi, OrbitAppPage } from "../api";
import { handleBridgeMessage } from "./appBridge";
import { APP_SANDBOX, buildSrcdoc } from "./appSandbox";

/**
 * Runs one app in its locked box (ADR-076). The iframe has `sandbox="allow-scripts"` only, a page with a strict CSP, and no way to reach
 * Orbit but `window.orbit`. A message counts only when it comes from this iframe, and it is answered for this app.
 */
export function AppRunner({
  app,
  api,
  className,
}: {
  /** The four fields that the runner reads. */
  readonly app: Pick<OrbitAppPage, "id" | "name" | "canAsk" | "html">;
  readonly api: AppsApi;
  readonly className?: string;
}) {
  const frame = useRef<HTMLIFrameElement>(null);
  const srcDoc = useMemo(() => buildSrcdoc(app.html), [app.html]);
  // The page loads once. A second load means the page sent its own frame to another address (a link, a form-less redirect, `location`).
  // A sandbox and a CSP cannot stop that, so the window stops the app at once and the bridge answers nobody (ADR-076).
  const loads = useRef(0);
  const [left, setLeft] = useState(false);
  useEffect(() => {
    // A new page (an approved change) loads once again. That is not an escape.
    loads.current = 0;
    setLeft(false);
  }, [srcDoc]);

  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      const target = frame.current?.contentWindow;
      if (!target || event.source !== target) return;
      void handleBridgeMessage(api, { id: app.id, canAsk: app.canAsk }, event.data).then((reply) => {
        // The page has no origin, so the target origin is "*". The reply holds only what the page asked for.
        if (reply) target.postMessage(reply, "*");
      });
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [api, app.id, app.canAsk]);

  if (left) {
    return (
      <p role="alert" className="rounded-[var(--orbit-radius-md)] border border-[var(--orbit-border)] px-3 py-2 text-[length:var(--orbit-text-body)] text-[var(--orbit-danger)]">
        This app tried to open another address, so Orbit stopped it. Open the app again to restart it. If this repeats, remove the app.
      </p>
    );
  }

  return (
    <iframe
      ref={frame}
      onLoad={() => {
        loads.current += 1;
        if (loads.current > 1) setLeft(true);
      }}
      title={`Artifact: ${app.name}`}
      sandbox={APP_SANDBOX}
      srcDoc={srcDoc}
      referrerPolicy="no-referrer"
      className={className ?? "h-[70vh] w-full rounded-[var(--orbit-radius-md)] border border-[var(--orbit-border)] bg-white"}
    />
  );
}
