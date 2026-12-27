import { makeSecretProviderDefinitionRegistry } from "@orbit/secret-provider-core/shared/definition";
import * as OnePassword from "@orbit/secret-provider-onepassword/shared/definition";

export const builtInSecretProviderDefinitions = makeSecretProviderDefinitionRegistry([
  OnePassword.definition,
]);
