import { Alert, AlertAction, AlertDescription, AlertTitle } from "../../components/ui/alert";
import { Button } from "../../components/ui/button";
import type { NativePermissions } from "./nativeBridge";

/** Sits above the chord rows. Shown only while the helper is attached and a permission is missing. */
export function PermissionBanner(props: {
  readonly permissions: NativePermissions | null;
  readonly onRequest: () => void;
}) {
  const { permissions } = props;
  if (!permissions || (permissions.inputMonitoring && permissions.accessibility)) return null;
  const hearing = !permissions.inputMonitoring;
  return (
    <Alert variant="warning" controlAlignment="first-line">
      <AlertTitle>{hearing ? "Orbit cannot hear keys yet." : "Orbit cannot type into other apps yet."}</AlertTitle>
      <AlertDescription>
        {hearing
          ? "Allow Input Monitoring so Orbit can see your push-to-talk keys. Orbit only listens: it never changes a key."
          : "Allow Accessibility so Dictate can type into the app in front."}
      </AlertDescription>
      <AlertAction>
        <Button size="xs" variant="outline" onClick={props.onRequest}>
          Allow in System Settings
        </Button>
      </AlertAction>
    </Alert>
  );
}
