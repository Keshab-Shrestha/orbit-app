import {
  homeExtension,
  homeWidgets,
  workerCommands,
  extensionSlots, pluginProgress,
} from "../packages/contracts/src/orbitExtensions.ts";

const [action, ...args] = process.argv.slice(2);
if (!action || action === "list") {
  console.log(JSON.stringify({ version: 1, workerCommands, extensionSlots, homeWidgets, pluginProgress }, null, 2));
} else if (action === "layout") {
  const widgets = args.map((arg) =>
    homeWidgets.find((widget) => widget.toLowerCase() === arg.toLowerCase()),
  );
  if (widgets.some((widget) => !widget) || new Set(widgets).size !== widgets.length) {
    throw new Error("Choose each widget at most once from " + homeWidgets.join(", "));
  }
  console.log(
    JSON.stringify(homeExtension(widgets.filter((widget) => widget !== undefined)), null, 2),
  );
} else {
  throw new Error('Use list or layout "Workload bars" "Git activity"');
}
