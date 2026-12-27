import * as AzureDevOpsDriver from "@orbit/source-control-azure-devops/server/driver";
import * as BitbucketDriver from "@orbit/source-control-bitbucket/server/driver";
import * as CursorOriginDriver from "@orbit/source-control-cursor-origin/server/driver";
import { builtInSourceControlDefinitions } from "@orbit/source-control-definitions/registry";
import * as ForgejoDriver from "@orbit/source-control-forgejo/server/driver";
import * as GitCafeDriver from "@orbit/source-control-gitcafe/server/driver";
import * as GitHubDriver from "@orbit/source-control-github/server/driver";
import * as GitLabDriver from "@orbit/source-control-gitlab/server/driver";

/** In the shared registry's order, which is the order hosts are listed and probed in. */
export const BUILT_IN_SOURCE_CONTROL_DRIVER_LIST = [
  GitHubDriver.driver,
  CursorOriginDriver.driver,
  GitLabDriver.driver,
  GitCafeDriver.driver,
  ForgejoDriver.driver,
  BitbucketDriver.driver,
  AzureDevOpsDriver.driver,
] as const;

export const sourceControlDefinitions = builtInSourceControlDefinitions;
