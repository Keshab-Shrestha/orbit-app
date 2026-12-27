import { useMediaQuery } from "../hooks/useMediaQuery";
import { isElectron } from "../env";
import { isLocalEnvironmentDisabled } from "../localEnvironment";
import { isPhoneGateway } from "./phoneGateway";

// A narrow web viewport gets the same UI as a paired iPhone. Gateway checks
// for transport, authentication and the native bridge remain independent.
export function usePhoneLayout() {
  const narrow = useMediaQuery("max-sm");
  return !isLocalEnvironmentDisabled() && (isPhoneGateway() || (narrow && !isElectron));
}
