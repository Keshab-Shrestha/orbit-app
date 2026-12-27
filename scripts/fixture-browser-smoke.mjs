import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";

const { chromium } = createRequire(new URL("../web/package.json", import.meta.url))("playwright");
const root = fileURLToPath(new URL("../", import.meta.url));
const firstChat = process.argv.includes("--first-chat");
const data = await mkdtemp(join(tmpdir(), "orbit-goal-browser-"));
const provider = fileURLToPath(new URL("./fixtures/goal-provider.mjs", import.meta.url));
await mkdir(join(data, "userdata"), { recursive: true });
await mkdir(join(data, "codex-home"));
// Exercise both configurations. Metrics from the disposable profile go only to a
// loopback sink, which discards request bodies and records no headers or payloads.
const metricsSink = process.argv.includes("--shell") && process.argv.includes("--reduced-motion")
  ? createServer((request, response) => {
      request.resume();
      response.writeHead(200, { "content-type": "application/x-protobuf" });
      response.end();
    })
  : null;
if (metricsSink) {
  metricsSink.listen(0, "127.0.0.1");
  await once(metricsSink, "listening");
  metricsSink.unref();
}
const metricsUrl = metricsSink ? "http://127.0.0.1:" + metricsSink.address().port + "/v1/metrics" : undefined;
await writeFile(join(data, "userdata/settings.json"), JSON.stringify({
  ...(metricsUrl ? { observability: { otlpMetricsUrl: metricsUrl } } : {}),
  ...(process.argv.includes("--chat-recovery") || process.argv.includes("--stage-native-chat-start") ? { continueThreadsAfterServerUpdate: false } : {}),
  providerInstances: {
    codex: {
      enabled: !firstChat, driver: "codex", config: {
        enabled: true, binaryPath: provider, homePath: join(data, "codex-home"),
        shadowHomePath: "", launchArgs: "", customModels: [],
      },
    },
    ...(firstChat ? { claudeAgent: { enabled: false, driver: "claudeAgent", config: {} } } : {}),
  },
}));

const automationDelivery = process.argv.includes("--automation-delivery");
if (automationDelivery) {
  await mkdir(join(data, "userdata/telegram"));
  await writeFile(join(data, "userdata/telegram/config.json"), JSON.stringify({
    allowedChats: [{ chatId: "42", label: "Fixture private chat" }, { chatId: "99", label: "Other fixture chat" }],
  }));
}

async function smokeAutomationDelivery(page, origin) {
  const slot = new Date(Date.now() - 20 * 60_000).toISOString();
  const response = await page.request.post(origin + "/orbit/api/workflows", {
    headers: { origin },
    data: { name: "Missed fixture", trigger: { kind: "schedule", every: `Once on ${slot.slice(0, 10)} at ${slot.slice(11, 16)} (UTC)` } },
  });
  assert.ok(response.ok(), await response.text());
  const { id } = await response.json();
  const db = new DatabaseSync(join(data, "orbit.sqlite"), { timeout: 1_000 });
  try {
    db.prepare("UPDATE workflows SET schedule_checked_at = ? WHERE id = ?").run(Date.parse(slot.slice(0, 16) + ":00Z") - 1, id);
  } finally {
    db.close();
  }
  for (let attempt = 0; attempt < 25; attempt += 1) {
    const response = await page.request.get(origin + `/orbit/api/workflows/${id}/history`);
    if (response.ok() && (await response.json()).items[0]?.result === "skipped") break;
    await new Promise((resolve) => setTimeout(resolve, 300));
  }
  await page.goto(origin + "/orbit/automations");
  await page.getByText(/Runs on/).waitFor();
  const history = page.getByRole("region", { name: "Run history" });
  await history.getByText("Missed", { exact: true }).waitFor();
  await history.getByText(/owning machine did not pick up/).waitFor();
  const machineHistory = page.getByRole("link", { name: "Machine run history" });
  assert.ok(new URL(await machineHistory.getAttribute("href"), origin).searchParams.get("machine"));
  await capture(page, "automation-owner-missed-run");
  await page.goto(origin + "/settings/connections?tab=channels");
  const chat = page.getByRole("combobox", { name: "Notification chat" });
  await chat.selectOption({ label: "Fixture private chat" });
  await page.getByLabel("HTTPS Orbit address").fill("https://orbit.example.test");
  await page.getByRole("button", { name: "Save destination", exact: true }).click();
  await page.getByRole("button", { name: "Turn off", exact: true }).waitFor();
  await page.reload();
  await chat.waitFor();
  assert.equal(await chat.inputValue(), "42");
  await capture(page, "automation-telegram-destination");
  console.log(`Automation owner, missed-run reason and saved Telegram destination passed in ${theme}.`);
}

function composer(page) {
  const input = page.locator("[contenteditable=true]").last();
  const submit = () => page.getByRole("button", { name: "Submit message", exact: true }).click();
  return {
    input,
    submit,
    async send(text) {
      await input.fill(text);
      await submit();
    },
  };
}

async function smokeProgress(page, origin) {
  const { input, submit, send } = composer(page);
  await page.goto(origin + "/new?prompt=Prepare%20the%20layout%20fixture");
  await input.waitFor();
  await submit();
  await page.getByText("Ready for the layout test.", { exact: true }).waitFor({timeout: 60000});
  const db = new DatabaseSync(join(data, "userdata", "statev2.sqlite"), { timeout: 3000 });
  try {
    const thread = decodeURIComponent(new URL(page.url()).pathname.split("/").at(-1));
    assert.ok(db.prepare("SELECT 1 FROM orchestration_v2_projection_threads WHERE thread_id=?").get(thread));
    const assignments = Array.from({ length: 10 }, (_, i) => ({
      agentId: "editor-" + i, agentName: "Editor " + i, assignmentId: "group-" + i,
      title: "Verify group " + i, instructions: "Check the glossary", startedTaskId: null,
      outputs: Array.from({length:5}, (_,j) => (i*5+j+1) + "/glossary.txt"),
      dispatchState: "completed", notified: true, execution: { audit: true, evidence: "reported" },
    }));
    const now = new Date().toISOString();
    db.prepare("INSERT INTO goals(goal_task_id,manager_thread_id,manager_agent_id,status,portions,created_at,updated_at) VALUES(?,?,?,'approved',?,?,?)")
      .run("glossary", thread, "lead", JSON.stringify(assignments), now, now);
    const open = page.getByRole("button", {name:/^Open team board/}).first();
    await open.click();
    const panel = page.getByRole("group", {name:"Assignment view"});
    const bar = (count) => page.locator('[aria-label="Verified progress"][aria-valuenow="'+count+'"][aria-valuemax="50"]').first();
    await bar(0).waitFor();
    const save = db.prepare("UPDATE goals SET portions=?,updated_at=? WHERE goal_task_id='glossary'");
    const timings = [];
    for (let i = 0; i < 20; i++) {
      const item = assignments[i % 10];
      const done = i < 10;
      item.execution = done ? {
        audit: true, evidence: "checked", files:item.outputs,
        fingerprints: item.outputs.map((_,j) => String(i*5+j+1).padStart(64,"0")),
      } : { ...item.execution, invalidated: [item.outputs[0]] };
      const count = done ? i + 1 : 19 - i;
      const view = i % 2 === 0 ? "Activity" : "Board";
      await panel.getByRole("button",{name:view,exact:true}).click();
      const start = performance.now();
      assert.equal(save.run(JSON.stringify(assignments),new Date().toISOString()).changes,1);
      await bar(count*5).waitFor({timeout:12000});
      await page.getByRole("button",{name:/^Open team board/}).filter({hasText:count+" of 10 verified"}).first().waitFor();
      const elapsed = Math.round(performance.now() - start);
      timings.push(elapsed);
      console.log(view, count*5, "of 50 verified in", elapsed, "ms");
      if (i === 9) {
        await send("How many outputs are verified in the glossary progress fixture?");
        await page.getByText("Saved glossary count: 50 of 50 outputs verified.", { exact:true }).waitFor();
      }
    }
    timings.sort((a,b)=>a-b);
    console.log("Saved change to displayed count p95",timings[18],"ms");
    assert.ok(timings[18] <= 5000);
  } finally {
    db.close();
  }
}


async function smokeLayout(page, origin) {
  const { input, send, submit } = composer(page);
  await page.goto(origin + "/new?prompt=Prepare%20the%20layout%20fixture");
  await input.waitFor();
  await submit();
  await page.getByText("Ready for the layout test.", { exact: true }).waitFor();
  const details = page.getByRole("button", { name: "Toggle thread details panel" });
  if (await details.getAttribute("aria-pressed") === "true") await details.click();
  const readLane = () => page.locator("[data-chat-canvas]").evaluate((node) => {
    const box = node.getBoundingClientRect();
    return { width: Math.round(box.width), end: parseFloat(node.style.getPropertyValue("--chat-lane-inset-end")) || 0 };
  });
  const before = await readLane();
  await send("open the smoke browser");
  const floating = page.getByRole("region", { name: "Floating browser preview" });
  await floating.waitFor({ timeout: 90_000 });
  await page.getByText("Opened the smoke browser.", { exact: true }).waitFor({ timeout: 90_000 });
  const initial = await floating.boundingBox();
  assert.ok(initial);
  const floatingInitial = await readLane();
  const drag = async (handle, dx, dy = 0) => {
    const box = await handle.boundingBox();
    assert.ok(box, "The browser's resize handle is visible");
    const x = box.x + box.width / 2;
    const y = box.y + box.height / 2;
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + dx, y + dy, { steps: 12 });
    await page.mouse.up();
  };
  await drag(floating.locator('[data-preview-mini-player-resize="west"]'), -320);
  const grown = await floating.boundingBox();
  assert.ok(grown.width > initial.width, "The floating browser grew");
  const floatingGrown = await readLane();
  await drag(floating.locator('[data-preview-mini-player-resize="west"]'), grown.width - initial.width);
  const shrunk = await floating.boundingBox();
  const floatingShrunk = await readLane();
  assert.ok(Math.abs(shrunk.width - initial.width) <= 2, "The floating browser returned to its starting width.");
  assert.deepEqual(floatingShrunk, floatingInitial, "The chat lane reflows as the floating browser shrinks.");
  console.log("Floating resize:", { before, floatingInitial, floatingGrown, floatingShrunk, widths: [initial.width, grown.width, shrunk.width] });
  const dock = floating.getByRole("button", { name: "Open preview in right panel" });
  await dock.focus();
  await dock.click();
  await floating.waitFor({ state: "hidden" });
  const panel = page.locator('[data-preview-panel-mode="inline"]').last();
  await panel.waitFor();
  const docked = await readLane();
  await drag(panel.getByRole("separator").first(), -270);
  const dockedGrown = await readLane();
  const widePanel = await panel.boundingBox();
  assert.ok(widePanel);
  const toggle = page.getByRole("button", { name: "Toggle right panel", exact: true }).first();
  await toggle.click();
  await panel.waitFor({ state: "hidden" });
  // Collapsing a browser tab floats it over the chat. Dismiss that preview
  // before checking the layout with no browser visible.
  await floating.waitFor();
  const dismiss = floating.getByRole("button", { name: "Close floating preview" });
  await dismiss.focus();
  await dismiss.click();
  await floating.waitFor({ state: "hidden" });
  const closed = await readLane();
  console.log("Docked resize:", { docked, dockedGrown, closed });
  assert.deepEqual(closed, before, "The chat regained its original layout after closing.");
  await toggle.click();
  await panel.waitFor();
  assert.deepEqual(await readLane(), dockedGrown, "Reopening restores the resized panel width.");

  // Clamp the same inline panel at a narrower width, then try its sheet presentation.
  await page.setViewportSize({ width: 1050, height: 900 });
  await panel.waitFor();
  await page.waitForFunction((width) => {
    const inline = document.querySelector('[data-preview-panel-mode="inline"]');
    return inline !== null && inline.getBoundingClientRect().width < width - 1;
  }, widePanel.width);
  await page.setViewportSize({ width: 950, height: 900 });
  await page.locator('[data-preview-panel-mode="sheet"]').waitFor();
  await page.setViewportSize({ width: 1440, height: 900 });
  await panel.waitFor();
  assert.deepEqual(await readLane(), dockedGrown, "The inline width survives a trip through sheet layout.");
  await panel.getByRole("button", { name: /^Close (Orbit layout fixture|Browser)$/i }).click();
  await panel.waitFor({ state: "hidden" });
  assert.deepEqual(await readLane(), before, "The chat recenters after closing the last browser tab.");
  console.log("Resizing, reopening, switching layouts, and closing the browser released the chat lane.");
}

const theme = process.env.ORBIT_FIXTURE_THEME ?? "void";
assert.ok(["void", "daylight"].includes(theme));
async function capture(page, name) {
  await page.waitForFunction((id) => document.documentElement.dataset.themeId === id, "orbit-" + theme);
  const dir = process.env.ORBIT_FIXTURE_SCREENSHOTS;
  if (!dir) return;
  await mkdir(dir, { recursive: true });
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({ path: join(dir, theme + "-" + name + ".png"), animations: "disabled" });
}

async function smokeShell(page, origin) {
  const routes = [
    ["dashboard", "Home"], ["work", "Work"],
    ["agents", "Agents"], ["automations", "Automations"], ["memory", "Memory"],
    ["workspace", "Workspace"], ["library", "Library"],
  ];
  const applyDesktopLayout = () => page.evaluate(() =>
    document.documentElement.classList.add("tauri-overlay"),
  );
  let titleHeight, titleSize, subtitleSize;
  for (const width of [1440, 1280, 960, 640]) {
    await page.setViewportSize({ width, height: 840 });
    for (const [id, name] of routes) {
      await page.goto(origin + "/orbit/" + id);
      await applyDesktopLayout();
      const surface = page.locator(`[data-orbit-page="${id}"]`);
      await surface.getByRole("heading", { level: 1, name, exact: true }).waitFor();
      const layout = await surface.evaluate((node) => {
        const header = node.querySelector('[data-slot="workspace-header"]');
        const title = header.querySelector('[data-slot="route-title"]');
        const surfaceBox = node.getBoundingClientRect();
        return {
          top: surfaceBox.top,
          right: surfaceBox.right,
          radius: getComputedStyle(node).borderTopLeftRadius,
          titleSize: getComputedStyle(title.querySelector("h1")).fontSize,
          subtitleSize: getComputedStyle(title.querySelector("p")).fontSize,
          titleHeight: title.getBoundingClientRect().height,
          headerHeight: header.getBoundingClientRect().height,
          headerOverflow: header.scrollWidth - header.clientWidth,
          viewportOverflow: document.documentElement.scrollWidth - innerWidth,
        };
      });
      const label = `${name} at ${width}px`;
      assert.equal(layout.top, 32, label + " starts below the desktop title bar");
      assert.equal(layout.radius, "0px", label + " has a square rail seam");
      assert.ok(Math.abs(layout.right - width) <= 1, label + " fills the application width");
      titleSize ??= layout.titleSize;
      subtitleSize ??= layout.subtitleSize;
      assert.equal(layout.titleSize, titleSize, id);
      assert.equal(layout.subtitleSize, subtitleSize, id);
      titleHeight ??= layout.titleHeight;
      assert.equal(layout.titleHeight, titleHeight, label + " uses the shared title row height");
      if (width >= 960) {
        assert.equal(layout.headerHeight, titleHeight + 1, label + " fits the controls in the title bar");
      }
      assert.ok(layout.headerOverflow <= 1, label + " fits the header controls");
      assert.ok(layout.viewportOverflow <= 1, label + " fits the window");
    }
  }
  await page.setViewportSize({ width: 960, height: 840 });
  await page.goto(origin + "/orbit/apps");
  await applyDesktopLayout();
  const more = page.getByRole("navigation", { name: "Sidebar controls", exact: true }).getByRole("button", { name: /^More/ });
  await more.press("ArrowDown");
  const menu = page.getByRole("menu", { name: "More destinations" });
  await menu.waitFor();
  assert.equal(await menu.getByRole("menuitem", {name:/^(Projects|Artifacts)$/}).count(),0);
  const current = menu.getByRole("menuitem", { name: /^Library(?:,|$)/ });
  assert.equal(await current.getAttribute("aria-current"), "page");
  await page.keyboard.press("m");
  const memory = menu.getByRole("menuitem", { name: "Memory", exact: true });
  await page.waitForFunction(() => document.activeElement?.getAttribute("aria-label") === "Memory");
  assert.ok(await memory.isVisible());
  await page.keyboard.press("Enter");
  await page.waitForURL(url => url.pathname === "/orbit/memory");
  await more.press("Enter");
  await menu.waitFor();
  const pinMemory = menu.getByRole("menuitem", { name: "Pin Memory to the sidebar" });
  const unpinMemory = menu.getByRole("menuitem", { name: "Unpin Memory from the sidebar" });
  await pinMemory.click({ trial: true });
  const pinBox = await pinMemory.boundingBox();
  assert.ok(pinBox);
  assert.equal(await more.getAttribute("data-active"), "true");
  await pinMemory.click();
  await unpinMemory.waitFor();
  assert.deepEqual(await unpinMemory.boundingBox(), pinBox, "pinning leaves the target under the pointer");
  assert.equal(await more.getAttribute("data-active"), "false");
  await unpinMemory.click();
  await pinMemory.waitFor();
  assert.deepEqual(await pinMemory.boundingBox(), pinBox, "unpinning preserves menu position");
  assert.equal(await more.getAttribute("data-active"), "true");
  await page.keyboard.press("Escape");
  await menu.waitFor({ state: "hidden" });
  await page.waitForFunction(() => document.activeElement?.getAttribute("aria-label")?.startsWith("More"));
  await page.getByRole("link", { name: "Activity", exact: true }).click();
  await page.getByRole("heading", { name: "Activity", level: 1 }).waitFor();
  await page.locator("[data-system-processes]").click();
  await capture(page, "shell-fleet");
  const workers = page.locator("#internal-workers");
  await workers.getByText(/workers · .*paused/).waitFor({ timeout: 15000 }).catch(async error => {
    console.error("Worker list:", await workers.innerText());
    throw error;
  });
  const scheduled = workers.getByRole("button", { name: /goal assignments/i });
  for (let pageNumber = 0; pageNumber < 10 && !(await scheduled.count()); pageNumber++) {
    const next = workers.getByRole("button", { name: "Next", exact: true });
    if (!(await next.isEnabled())) break;
    await next.click();
  }
  await scheduled.click();
  await workers.getByRole("button", { name: "Pause worker", exact: true }).click();
  await workers.getByRole("button", { name: "Confirm pause", exact: true }).click();
  await workers.getByRole("button", { name: "Resume worker", exact: true }).waitFor();
  await capture(page, "shell-worker-paused");
  await page.goto(origin + "/orbit/dashboard");
  await applyDesktopLayout();
  assert.equal(await page.getByRole("button", { name: "Your day", exact: true }).count(), 0);
  await page.getByRole("button", { name: "Briefing", exact: true }).click();
  await page.getByRole("dialog", { name: "Briefing", exact: true }).getByText(/Updated today/).waitFor();
  await page.keyboard.press("Escape");
  await page.getByRole("button", {name:/^What needs you/}).click();
  await page.getByText(/goal assignments · scheduled checks paused/i).waitFor();
  await capture(page, "shell-worker-alert");
  await page.getByRole("link", { name: "Worker alerts · Primary machine" }).click();
  await page.waitForURL("**/orbit/fleet#internal-workers");
  await page.reload();
  await applyDesktopLayout();
  await workers.getByText(/workers · 1 paused/).waitFor();
  for (let pageNumber = 0; pageNumber < 10 && !(await scheduled.count()); pageNumber++) {
    await workers.getByRole("button", { name: "Next", exact: true }).click();
  }
  await scheduled.click();
  await workers.getByRole("button", { name: "Resume worker", exact: true }).click();
  await workers.getByRole("button", { name: "Confirm resume", exact: true }).click();
  await workers.getByText(/workers · 0 paused/).waitFor();
  await workers.getByRole("button", { name: "History", exact: true }).click();
  const history = workers.getByRole("list", { name: "Worker history" });
  assert.deepEqual(await history.locator("li > span").allTextContents(), ["resumed", "paused", "registered"]);
  await history.scrollIntoViewIfNeeded();
  await capture(page, "shell-worker-resumed");
  await page.goto(origin + "/orbit/fleet?machine=missing-fixture-machine#internal-workers");
  await applyDesktopLayout();
  await workers.getByText("Connect a machine to see its workers.").waitFor();
  assert.equal(await workers.getByRole("button").count(), 0);
  await page.getByLabel("Activity machine").selectOption("");
  await workers.getByText(/workers · 0 paused/).waitFor();
  // Walk the same list a user sees, including protected services. Never actuate a
  // delivery, cleanup or recovery worker just to prove that it is selectable.
  const discovered = [];
  const rowButtons = workers.locator("[data-worker-id]");
  for (let index = 0; index < 50; index++) {
    const batch = await rowButtons.evaluateAll(nodes => nodes.map(node => ({
      id: node.dataset.workerId, mode: node.dataset.workerMode,
    })));
    for (const [i, entry] of batch.entries()) {
      await rowButtons.nth(i).getByRole("button").click();
      const canPause = await workers.getByRole("button", { name: "Pause worker", exact: true }).count();
      assert.equal(canPause, entry.mode === "listener" ? 0 : 1, entry.id + " controls");
      discovered.push(entry);
    }
    const next = workers.getByRole("button", { name: "Next", exact: true });
    if (!(await next.isEnabled())) break;
    await next.click();
  }
  assert.ok(discovered.some(entry => entry.id === "goal-assignments"));
  const expectedWorkers = (await readFile(join(root, "scripts/orbit-surface-baseline.txt"), "utf8"))
    .split("\n").filter(id => /^(scheduledWorker|protectedWorker|pluginOperation)\./.test(id))
    .map(id => id.split(".")[1])
    .filter(id => metricsSink || id !== "process-metrics");
  assert.deepEqual(discovered.map(entry => entry.id).sort(), expectedWorkers.sort());
  assert.equal(new Set(discovered.map(entry => entry.id)).size, discovered.length);
  await workers.getByText(new RegExp("^" + discovered.length + " workers ·")).waitFor();
  if (process.env.ORBIT_FIXTURE_SCREENSHOTS) {
    await writeFile(join(process.env.ORBIT_FIXTURE_SCREENSHOTS, theme + "-workers.json"), JSON.stringify(discovered, null, 2));
  }
  console.log("Worker pause, reload and resume verified in " + theme + ", inspected " + discovered.length + " workers");

  await page.goto(origin + "/orbit/fleet#plugin-activity");
  await applyDesktopLayout();
  const pluginRows = workers.locator('[data-worker-mode="request"]');
  await pluginRows.first().waitFor();
  assert.equal(await pluginRows.count(), 5);
  assert.equal(await workers.locator("[data-worker-id]").count(), 5);
  const firstPlugin = pluginRows.first().getByRole("button");
  await firstPlugin.focus();
  await firstPlugin.press("Enter");
  await workers.getByRole("button",{name:"Pause worker",exact:true}).waitFor();
  assert.equal(await firstPlugin.getAttribute("aria-pressed"), "true");
  await capture(page,"plugin-operations");
  // Composite computed foreground and background fills in sRGB. This covers
  // the text of these five rows, not arbitrary gradients or the entire app.
  const ratios = await workers.locator("[data-worker-id] span.block").evaluateAll(nodes => {
    const canvas = document.createElement("canvas");
    canvas.width=canvas.height=1;
    const ctx=canvas.getContext("2d",{willReadFrequently:true});
    const luminance=()=>{
      const rgb = Array.from(ctx.getImageData(0,0,1,1).data).slice(0,3).map(c=>c/255)
        .map(c=>c<=0.04045?c/12.92:((c+0.055)/1.055)**2.4);
      return rgb[0]*0.2126+rgb[1]*0.7152+rgb[2]*0.0722;
    };
    const fill=color=>{ctx.fillStyle=color;ctx.fillRect(0,0,1,1);};
    return nodes.map(node=>{
      const colors=[];
      for (let el=node;el;el=el.parentElement) colors.unshift(getComputedStyle(el).backgroundColor);
      fill("white");
      colors.forEach(fill);
      const bg=luminance();
      fill(getComputedStyle(node).color);
      const fg=luminance();
      return (Math.max(fg,bg)+0.05)/(Math.min(fg,bg)+0.05);
    });
  });
  assert.equal(ratios.length,10);
  console.log("Plugin row text minimum contrast in " + theme + ": " + Math.min(...ratios).toFixed(2));
  assert.ok(Math.min(...ratios)>=4.5);
  // A CSS zoom regression check for header controls, separate from native accessibility testing.
  await page.setViewportSize({ width: 1280, height: 1000 });
  await page.evaluate(() => { document.documentElement.style.zoom = "2"; });
  const activityTabs = page.getByLabel("Activity view");
  await activityTabs.waitFor();
  const bounds = await activityTabs.boundingBox();
  assert.ok(bounds && bounds.x >= 0 && bounds.x + bounds.width <= 1281, "Activity tabs fit at 200% CSS zoom");
  await capture(page, "shell-fleet-zoom");
  assert.ok(await workers.evaluate(element=>element.scrollWidth<=element.clientWidth+1), "Worker controls fit at 200% zoom");
  await workers.getByRole("button",{name:"All workers",exact:true}).click();
  await workers.getByText(new RegExp("^" + discovered.length + " workers ·")).waitFor();
  // This server stays off and untrusted. The disposable profile never starts a plugin.
  await page.setViewportSize({ width: 960, height: 840 });
  await page.goto(origin + "/orbit/library?tab=plugins");
  await applyDesktopLayout();
  await page.getByRole("button", { name: "Add server", exact: true }).first().click();
  const form = page.getByRole("dialog");
  await form.getByRole("textbox", { name: "Name", exact: true }).fill("fixture-docs");
  await form.getByRole("textbox", { name: "Command", exact: true }).fill("fixture-docs");
  await form.getByRole("button", { name: "Add server", exact: true }).click();
  const selector = page.getByRole("button", { name: /Select plugin [0-9]+, fixture-docs/ });
  await selector.click();
  await page.getByRole("button", { name: /Select plugin [0-9]+, fixture-docs/, pressed: true }).waitFor();
  await capture(page, "shell-plugins");
  await page.setViewportSize({ width: 640, height: 840 });
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
  await capture(page, "shell-plugins-narrow");
  await page.setViewportSize({ width: 960, height: 840 });

  await page.goto(origin + "/pull-requests");
  await applyDesktopLayout();
  const pullRequests = page.locator('[data-slot="sidebar-inset"]').getByRole("heading", { level: 1, name: "Source control" });
  await pullRequests.waitFor();

  await page.goto(origin + "/orbit/projects");
  const project = join(data, "shell-project");
  await mkdir(project);
  await writeFile(join(project, "note.txt"), "Workspace test");
  await writeFile(join(project, "demo.ts"), "const example = 42;");
  await writeFile(join(project, "mark.svg"), '<svg xmlns="http://www.w3.org/2000/svg" width="120" height="60"><circle cx="30" cy="30" r="24"/></svg>');
  const report = await page.context().newPage();
  await report.setContent("<h1>Workspace report</h1>");
  await report.pdf({path:join(project, "report.pdf")});
  await report.close();
  const git = (...args) => execFileSync("git", ["-C", project, "-c", "user.name=Orbit Fixture", "-c", "user.email=fixture@example.test", "-c", "commit.gpgsign=false", ...args]);
  git("init", "-q", "-b", "main");
  git("add", ".");
  git("commit", "-qm", "Initial documents");
  git("checkout", "-qb", "detail");
  git("commit", "-qm", "Detail", "--allow-empty");
  git("checkout", "-q", "main");
  git("commit", "-qm", "Main changes", "--allow-empty");
  git("merge", "-q", "--no-ff", "detail", "-m", "Merge document changes");
  await page.getByLabel("Folder path or clone URL").fill(project);
  await page.getByRole("button", { name: "Add", exact: true }).click();
  await page.getByRole("button", { name: "shell-project", exact: true }).waitFor();
  await page.goto(origin + "/orbit/automations?tab=schedules");
  await page.getByRole("button",{name:"New schedule",exact:true}).click();
  const scheduleForm = page.getByRole("dialog",{name:"New schedule"});
  await scheduleForm.getByLabel("Title").fill("Weekly summary");
  await scheduleForm.getByLabel("Prompt").fill("Summarize recent tasks");
  await scheduleForm.getByRole("button",{name:"Weekdays"}).click();
  await scheduleForm.getByLabel("Enable schedule on save").uncheck();
  await scheduleForm.getByRole("button",{name:"Create schedule"}).click();
  await page.getByRole("heading",{name:"Weekly summary"}).waitFor();
  await page.reload();
  await page.getByRole("button",{name:/^Paused [1-9]/}).click();
  const scheduleSearch = page.getByRole("searchbox",{name:"Search automations"});
  await scheduleSearch.fill("irrelevant");
  await page.getByText("No matching schedules.").waitFor();
  await scheduleSearch.fill("Weekly summary");
  await page.getByRole("button",{name:"Edit",exact:true}).click();
  const weekdays = page.getByRole("group",{name:"Repeat on"});
  await weekdays.waitFor();
  assert.equal(await weekdays.getByRole("button",{pressed:true}).count(),5);
  assert.equal(new Set(await weekdays.getByRole("button").evaluateAll(days=>days.map(d=>d.offsetTop))).size, 1);
  await page.keyboard.press("Escape");
  await page.goto(origin + "/pull-requests");
  await page.getByText("Git history by project", {exact:true}).click();
  const historyProject = page.getByLabel("Git history project");
  const option = historyProject.locator("option").filter({hasText:"shell-project"});
  await option.waitFor({state:"attached"});
  assert.equal(await page.getByTestId("git-log").count(), 0);
  await historyProject.selectOption(await option.getAttribute("value"));
  await page.getByTestId("git-log").getByText("Merge document changes").waitFor();
  await page.getByRole("link", {name:"Open project in Workspace"}).click();
  await page.getByRole("heading", {name:"shell-project"}).waitFor();
  await page.getByRole("tab", {name:"Files",exact:true}).click();
  const openFile = name => page.getByRole("treeitem", {name,exact:true}).click();
  await openFile("demo.ts");
  await page.locator(".orbit-file-editor pre span[style]").first().waitFor();
  await page.getByRole("textbox", {name:"demo.ts"}).fill("const example = 43;");
  await page.getByText("Autosave on",{exact:true}).waitFor();
  assert.equal(await readFile(join(project, "demo.ts"), "utf8"), "const example = 43;");
  await openFile("note.txt");
  await page.getByRole("textbox",{name:"note.txt"}).fill("Updated text");
  await page.getByText("Autosave on",{exact:true}).waitFor();
  assert.equal(await readFile(join(project, "note.txt"), "utf8"), "Updated text");
  await openFile("mark.svg");
  await page.getByText(/120 × 60/).first().waitFor();
  await openFile("report.pdf");
  await page.locator('canvas[aria-label="Page 1"]').waitFor();
  await page.goto(origin + "/orbit/memory");
  await page.getByTestId("ultra-orb-view").or(page.getByTestId("orb-graph-view")).waitFor();
  await page.getByRole("button",{name:"New note",exact:true}).click();
  const note = page.getByRole("dialog",{name:"New note"});
  await note.getByRole("textbox").first().fill("Greenhouse");
  await note.getByRole("textbox").last().fill("Check the orchids");
  await note.getByRole("button",{name:"Save note"}).click();
  for (const query of ["Greenhouse","orchids"]) {
    await page.getByRole("combobox",{name:"Search memory by title or content"}).fill(query);
    await page.getByRole("listbox",{name:"Matching notes"}).getByRole("button",{name:/Greenhouse/}).first().click();
    await page.getByLabel("Note: Greenhouse").waitFor();
  }
  await page.goto(origin + "/new?prompt=Prepare%20the%20layout%20fixture");
  await applyDesktopLayout();
  const chat = composer(page);
  await chat.input.waitFor();
  const rail = page.getByRole("navigation", { name: "Sidebar controls", exact: true });
  assert.equal(await rail.count(), 1);
  await chat.submit();
  await page.getByText("Ready for the layout test.", { exact: true }).waitFor();
  const details = page.getByRole("button", { name: "Toggle thread details panel" });
  assert.equal(await page.getByRole("button",{name:"Toggle terminal drawer"}).count(),0);
  assert.equal(await page.getByRole("button",{name:"Watch CI or pull request"}).count(),0);
  const wasOpen = await details.getAttribute("aria-pressed");
  await details.click();
  assert.notEqual(await details.getAttribute("aria-pressed"), wasOpen);
  await details.click();

  for (const command of ["/model", "/provider"]) {
    await chat.input.fill(command);
    await chat.input.press("Enter");
    const picker = page.locator("[data-model-picker-content]").last();
    await picker.waitFor();
    await page.keyboard.press("Escape");
    await picker.waitFor({ state: "hidden" });
    assert.equal((await chat.input.innerText()).trim(), "");
  }
  await chat.input.fill("/usage");
  await chat.submit();
  const usageCommand = page.getByRole("dialog", { name: "Usage", exact: true });
  await usageCommand.waitFor();
  await page.keyboard.press("Escape");
  await usageCommand.waitFor({ state: "hidden" });
  await chat.input.waitFor();
  assert.equal((await chat.input.innerText()).trim(), "");

  await rail.getByRole("link", { name: "Settings", exact: true }).click();
  const settings = page.getByRole("dialog", { name: "Settings", exact: true });
  await settings.waitFor();
  const modalBounds = async (modal) => {
    const box = await modal.boundingBox();
    assert.ok(box && box.y >= 32 && box.x >= 0 && box.x + box.width <= 960 && box.y + box.height <= 840);
  };
  await modalBounds(settings);
  await page.keyboard.press("Escape");
  await settings.waitFor({ state: "hidden" });

  await page.setViewportSize({ width: 960, height: 640 });
  await page.goto(origin + "/settings/connections?tab=access");
  await applyDesktopLayout();
  await settings.getByRole("button", { name: "Create link", exact: true }).click();
  const pairing = page.getByRole("dialog", { name: "Create pairing link" });
  await pairing.waitFor();
  await page.waitForFunction(() => {
    const popup = Array.from(document.querySelectorAll('[data-slot="dialog-popup"]')).at(-1);
    const bounds = popup?.getBoundingClientRect();
    return bounds && bounds.top >= 32 && bounds.bottom <= innerHeight;
  });
  await pairing.getByRole("button", { name: "Cancel", exact: true }).click();
  await pairing.waitFor({ state: "hidden" });

  await page.setViewportSize({ width: 960, height: 840 });
  const usage = page.getByRole("dialog", { name: "Usage", exact: true });
  await page.goto(origin + "/usage");
  await applyDesktopLayout();
  await usage.waitFor();
  await modalBounds(usage);
  console.log(`Shell verified in ${theme}: ${routes.length} routes at 1440, 1280, 960 and 640px, plus Chat, Pull requests, Settings, Usage and the More menu.`);
}

async function smokeOverview(page, origin) {
  await page.goto(origin + "/orbit/dashboard");
  const mainNav = page.getByRole("navigation", { name: "Main", exact: true });
  await page.getByRole("button", { name: /^What needs you/ }).waitFor();
  await page.getByTestId("orchestration-graph").waitFor();
  assert.equal(await page.getByRole("navigation", { name: "Orbit workspace" }).count(), 0);
  await page.getByTestId("orbit-logo").click();
  assert.equal(await mainNav.getByRole("link", { name: "Home", exact: true }).count(), 0);
  await page.getByRole("button", { name: /^What needs you/ }).click();
  await page.getByTestId("needs-you").getByRole("link", {
    name: "Review task Review release checklist", exact: true,
  }).click();
  const taskDrawer = page.getByRole("dialog", { name: "Task" });
  await taskDrawer.waitFor();
  assert.ok(new URL(page.url()).hash, "the open task has a Board URL");
  await taskDrawer.getByRole("button", { name: "Close", exact: true }).click();
  await page.waitForURL((url) => url.hash === "");
  await page.reload();
  await page.getByRole("heading", { name: "Work", exact: true }).waitFor();
  assert.equal(await taskDrawer.count(), 0, "closing the drawer clears the URL selection");

  await page.setViewportSize({ width: 960, height: 840 });
  const board = page.locator("[data-board-lanes]");
  await board.waitFor();
  const laneLayout = await board.evaluate((grid) => ({
    overflow: grid.scrollWidth - grid.clientWidth,
    rows: new Set(Array.from(grid.querySelectorAll("[data-lane]"), (lane) => lane.offsetTop)).size,
  }));
  assert.ok(laneLayout.overflow <= 1, "the half-width board fits without an inner scrollbar");
  assert.ok(laneLayout.rows > 1, "the lanes wrap onto additional rows");
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(origin + "/orbit/dashboard");
  const more = mainNav.getByRole("button", { name: /^More/ });
  await more.click();
  assert.equal(await page.getByRole("menuitem", { name: /(?:pin|unpin) home/i }).count(), 0);
  await page.getByRole("menuitem", { name: "Unpin Workspace from the rail" }).click();
  await page.getByRole("menuitem", { name: "Pin Workspace to the rail" }).click();
  await page.getByRole("menuitem", { name: "Workspace", exact: true }).click();
  await more.click();
  await page.getByRole("menuitem", { name: "Unpin Workspace from the rail" }).click();
  await page.keyboard.press("Escape");
  assert.equal(await mainNav.getByRole("link", { name: "Workspace", exact: true }).count(), 0);

  await page.getByRole("link",{name:"Manage projects"}).click();
  const folder = join(data, "overview-project");
  await mkdir(folder, { recursive: true });
  await writeFile(join(folder, "overview.txt"), "Orbit workspace preview");
  await page.getByLabel("Folder path or clone URL").fill(folder);
  await page.getByRole("button", { name: "Add", exact: true }).click();
  await page.getByRole("button", { name: "overview-project", exact: true }).click();
  await page.getByRole("button", { name: "Rename", exact: true }).click();
  await page.getByLabel("Project name").fill("Overview fixture");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await page.getByRole("heading", { name: "Overview fixture" }).waitFor();
  await page.getByRole("button", { name: "Open workspace" }).click();
  await page.waitForURL((url) => url.pathname === "/orbit/workspace");
  await page.getByRole("searchbox", {name:/Search .* files/}).fill("overview.txt");
  await page.getByRole("treeitem", { name: "overview.txt" }).click();
  const fileEditor = page.getByRole("textbox",{name:"overview.txt"});
  assert.equal(await fileEditor.inputValue(), "Orbit workspace preview");
  await fileEditor.fill("Saved from Workspace");
  await page.getByText("Autosave on", {exact:true}).waitFor();
  assert.equal(await readFile(join(folder,"overview.txt"),"utf8"), "Saved from Workspace");
  await capture(page, "workspace-file");
  await page.getByRole("tab", { name: /^Changes/ }).click();
  await page.getByRole("tab", { name: "Git", exact: true }).click();
  await page.getByText("Branch", { exact: true }).first().waitFor();
  await page.goto(origin + "/orbit/dashboard");
  await page.goto(origin + "/orbit/workspace");
  await page.getByRole("heading", { name: "Overview fixture" }).waitFor();

  const created = await page.evaluate(async () => {
    const response = await fetch("/orbit/api/apps", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "Release checklist", description: "Release review notes", html: "<p>Ready for review</p>", canAsk: false }),
    });
    return { status: response.status, body: await response.text() };
  });
  assert.equal(created.status, 201, created.body);
  await page.setViewportSize({ width: 760, height: 800 });
  assert.ok((await mainNav.boundingBox()).width < 64, "the rail stays compact on workspace pages");
  await more.click();
  await page.getByRole("menuitem", { name: /^Library(?:,|$)/ }).click();
  await page.getByRole("button", { name: "Artifacts",exact:true }).click();
  await page.getByRole("button", { name: "Open Release checklist" }).click();
  const drawer = page.getByRole("dialog", { name: "Release checklist" });
  await drawer.getByRole("tab", { name: "Code" }).click();
  await drawer.locator("pre").getByText("<p>Ready for review</p>", { exact: true }).waitFor();
  await drawer.getByRole("tab", { name: "Versions" }).click();
  await drawer.getByText("Current", { exact: true }).waitFor();
  await drawer.getByRole("tab", { name: "Preview" }).click();
  await drawer.frameLocator("iframe").getByText("Ready for review").waitFor();
  await page.setViewportSize({ width: 1440, height: 900 });
}

async function smokeAppearance(page, origin) {
  await smokeOverview(page, origin);
  await page.goto(origin + "/orbit/work");
  const panel = page.getByRole("navigation", { name: "Main", exact: true });
  await panel.getByRole("link", { name: "Automations" }).click();
  await page.getByTestId("automations-list-pane").getByRole("button", { name: "New workflow", exact: true }).click();
  await page.getByLabel("Name", { exact: true }).fill("Fixture workflow");
  const editor = page.getByRole("complementary", { name: "Edit workflow" });
  await editor.getByRole("radio", { name: "When something happens" }).click();
  await editor.getByRole("button", { name: "task.done", exact: true }).click();
  await editor.getByRole("button", { name: "Add step" }).click();
  await editor.getByLabel("Agent of step 1").selectOption({ label: "Smoke Writer" });
  await editor.getByLabel("Task of step 1").fill("Review the release notes.");
  await capture(page, "automation-editor");
  await editor.getByRole("button", { name: "Save", exact: true }).click();
  await page.getByRole("heading", { name: "Fixture workflow" }).waitFor();
  const toggle = page.getByRole("button", { name: /^Turn (on|off)$/ });
  const next = (await toggle.innerText()).trim() === "Turn on" ? "Turn off" : "Turn on";
  await toggle.click();
  await page.getByRole("button", { name: next, exact: true }).waitFor();
  await page.reload();
  await page.getByRole("heading", { name: "Fixture workflow" }).waitFor();
  await page.getByRole("button", { name: next, exact: true }).waitFor();
  await page.getByRole("button", { name: "Edit", exact: true }).click();
  assert.equal(await editor.getByLabel("Task of step 1").inputValue(), "Review the release notes.");
  assert.ok(await editor.getByRole("radio", { name: "When something happens" }).isChecked());
  await page.setViewportSize({ width: 680, height: 800 });
  const bounds = await editor.boundingBox();
  assert.ok(bounds && bounds.x >= 0 && bounds.x + bounds.width <= 681);
  await editor.getByRole("button", { name: "Cancel" }).click();
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.getByRole("button", { name: /^On a timer 0$/ }).click();
  await page.getByText("No workflows match", { exact: true }).waitFor();
  assert.equal(await page.getByRole("button", { name: /^(Run|Edit|Delete)$/ }).count(), 0);
  await page.getByRole("button", { name: /^All 1$/ }).click();
  await page.getByRole("heading", { name: "Fixture workflow" }).waitFor();
  await page.getByRole("button", { name: /^Schedules/ }).click();
  await page.getByRole("region", {name:"Schedules"}).waitFor();
  assert.equal(await page.getByRole("heading", { name: "Fixture workflow" }).count(), 0);
  await page.getByRole("button", {name:"Workflows",exact:true}).click();
  await page.getByRole("heading", {name:"Fixture workflow"}).waitFor();
  for (const route of ["dashboard", "agents", "library", "automations", "memory", "apps", "workspace", "projects", "backup", "work?tab=inbox"]) {
    await page.goto(origin + "/orbit/" + route);
    await page.locator("[data-orbit-page] h1").waitFor();
    assert.ok(await page.locator("[data-orbit-page] h1").innerText());
    await page.locator('[data-orbit-page] :is([aria-busy="true"][aria-label="Loading"], [data-slot="orbit-load-state"])').first().waitFor({ state: "hidden" });
    await capture(page, route.replace("?tab=", "-"));
  }
  await page.goto(origin + "/orbit/library?tab=skills&skillView=pending");
  const pending = page.getByRole("tab", { name: /^Pending/ });
  await pending.waitFor();
  assert.equal(await pending.getAttribute("aria-selected"), "true");

  const hubStatusPath = "**/orbit/api/hub/status";
  const hubSkillsPath = "**/orbit/api/hub/skills?query=*";
  const searchResponse = Promise.withResolvers();
  await page.route(hubStatusPath, (route) => route.fulfill({ json: { available: true, source: "fixture/skills" } }));
  await page.route(hubSkillsPath, async (route) => {
    if (new URL(route.request().url()).searchParams.get("query")) await searchResponse.promise;
    await route.fulfill({ json: { items: [] } });
  });
  try {
    await page.reload();
    await page.getByRole("tab", { name: "Browse", exact: true }).click();
    const hubSearch = page.getByRole("searchbox", { name: "Search the hub" });
    await hubSearch.fill("quality");
    await page.getByText("Searching skills…", { exact: true }).waitFor();
    assert.ok(await hubSearch.evaluate((input) => document.activeElement === input));
    searchResponse.resolve();
    await page.getByText("No skill matches", { exact: true }).waitFor();
    assert.equal(await hubSearch.inputValue(), "quality");
  } finally {
    searchResponse.resolve();
    await page.unroute(hubStatusPath);
    await page.unroute(hubSkillsPath);
  }

  await page.goto(origin + "/orbit/fleet");
  const diagnostics = page.getByRole("link", { name: "Open diagnostics" });
  await diagnostics.waitFor();
  const machine = new URL(await diagnostics.getAttribute("href"), origin).searchParams.get("machine");
  assert.ok(machine, "Fleet links to Diagnostics for a specific environment");
  await diagnostics.click();
  await page.waitForURL((url) => url.searchParams.get("tab") === "diagnostics" && url.searchParams.get("machine") === machine);
  await page.getByRole("heading", { name: /^Diagnostics for / }).waitFor();

  await page.goto(origin + "/settings/appearance#glass-surfaces");
  const glass = page.getByRole("switch", { name: "Glass surfaces", exact: true });
  await glass.waitFor();
  const wasOn = await glass.isChecked();
  const settings = page.getByRole("dialog", { name: "Settings", exact: true });
  const hasBlur = () => settings.evaluate((popup) => getComputedStyle(popup).backdropFilter !== "none");
  assert.equal(await hasBlur(), wasOn);
  await glass.click();
  await page.waitForFunction((value) => document.documentElement.dataset.glass === value, wasOn ? "off" : "on");
  assert.equal(await hasBlur(), !wasOn);
  await glass.click();
  await page.waitForFunction((value) => document.documentElement.dataset.glass === value, wasOn ? "on" : "off");
  await capture(page, "appearance");
  await page.goto(origin + "/settings/general");
  const search = page.getByRole("combobox", { name: "Search settings" });
  await search.fill("Glass surfaces");
  await page.getByRole("listbox", { name: "Settings search results" }).waitFor();
  await search.press("Enter");
  await glass.waitFor();
  await page.waitForFunction(() => document.activeElement?.id === "glass-surfaces" || location.hash === "#glass-surfaces");

  await page.goto(origin + "/settings/open-source-licenses");
  const notice = page.getByText("Orbit attribution notice", { exact: true });
  await notice.click();
  const attribution = (await readFile(join(root, "NOTICE"), "utf8")).split(" (https")[0];
  await page.getByText(attribution).waitFor();
}

async function checkExpandedDrawerGrip(page, drawer) {
  await drawer.getByRole("button", { name: "Expand the panel" }).click();
  const grip = drawer.getByRole("separator", { name: /^Resize panel/ });
  const before = await drawer.boundingBox();
  const handle = await grip.boundingBox();
  assert.ok(before && handle);
  const x = handle.x + handle.width - 1;
  const y = handle.y + handle.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  assert.equal((await drawer.boundingBox()).width, before.width);
  await page.mouse.move(x + 80, y, { steps: 4 });
  await page.mouse.up();
  assert.ok(Math.abs((await drawer.boundingBox()).width - (before.width - 80)) <= 1);
  await grip.dblclick();
}

async function addReviewCheckout(page, origin, action = "New goal here", sourceControl) {
  const repo = join(data, "review-main");
  const checkout = join(data, "review-checkout");
  await mkdir(repo);
  await writeFile(join(repo, "release-notes.txt"), "Draft release notes\n");
  await writeFile(join(repo, ".orbit-review-fixture"), "");
  await writeFile(join(repo, "package.json"), JSON.stringify({ scripts: { test: "node --test check.cjs", "test:revision": "node --test revision.cjs" } }));
  await writeFile(join(repo, "check.cjs"), `const assert = require("node:assert/strict");
const fs = require("node:fs");
require("node:test")("release notes are ready", () => assert.equal(fs.readFileSync("release-notes.txt", "utf8"), "Reviewed release notes\\n"));
`);
  await writeFile(join(repo, "revision.cjs"), `const assert = require("node:assert/strict");
const fs = require("node:fs");
require("node:test")("feedback was applied", () => assert.equal(fs.readFileSync("release-notes.txt", "utf8"), "Revised release notes\\n"));
`);
  const git = (...args) => execFileSync("git", ["-C", repo, ...args]);
  git("init", "-q", ...(sourceControl ? ["-b", "orbit-fixture-base"] : []));
  git("add", ".");
  git("-c", "user.name=Orbit Fixture", "-c", "user.email=fixture@example.test", "commit", "-qm", "Seed review checkout");
  git("worktree", "add", "-qb", sourceControl?.branch ?? "orbit-review-fixture", checkout);
  if (sourceControl) git("remote", "add", "origin", sourceControl.remote);

  const remote = join(data, "review-remote.git");
  if (chatPublish) {
    execFileSync("git", ["init", "--bare", "-q", remote]);
    git("config", "user.name", "Orbit Fixture");
    git("config", "user.email", "fixture@example.test");
    git("config", "commit.gpgsign", "false");
    git("remote", "add", "origin", remote);
    git("push", "-q", "origin", "HEAD:refs/heads/main");
    execFileSync("git", ["-C", checkout, "push", "-qu", "origin", "orbit-review-fixture"]);
  }

  await page.goto(origin + "/orbit/projects");
  for (const path of [repo, checkout]) {
    await page.getByLabel("Folder path or clone URL").fill(path);
    await page.getByRole("button", { name: "Add", exact: true }).click();
    await page.getByRole("button", { name: path === repo ? "review-main" : "review-checkout", exact: true }).waitFor();
  }
  await page.getByRole("button", { name: "review-checkout", exact: true }).click();
  await page.getByRole("button", { name: action, exact: true }).click();
  return { repo, checkout, remote };
}

async function interceptRoomRetries(page) {
  const attempts = [];
  await page.routeWebSocket("**/ws?**", (socket) => {
    const server = socket.connectToServer();
    socket.onMessage((frame) => {
      const request = JSON.parse(frame.toString());
      const command = request.payload;
      if (request.tag === "orchestration.dispatchCommand" && command?.context?.roomPost?.text === "Room retry check") {
        attempts.push(command);
        if (attempts.length === 1) {
          socket.send(JSON.stringify({
            _tag: "Exit",
            requestId: request.id,
            exit: {
              _tag: "Failure",
              cause: [{
                _tag: "Fail",
                error: {
                  _tag: "OrchestrationV2DispatchCommandError",
                  commandId: command.commandId,
                  commandType: command.type,
                  message: "Fixture rejected one delivery.",
                },
              }],
            },
          }));
          return;
        }
      }
      server.send(frame);
    });
  });
  return attempts;
}

async function saveVerifiedRunSkill(page, origin, review, runChat) {
  const action = review.getByRole("button", { name: "Draft skill from run" });
  const draft = page.getByRole("dialog", { name: "Draft skill from run", exact: true });
  const name = "Repeatable release review";
  const readSkill = async () => {
    const response = await page.request.get(origin + "/orbit/api/skills");
    assert.ok(response.ok());
    return (await response.json()).items.find((skill) => skill.name === name);
  };
  await action.click();
  await draft.getByRole("textbox", { name: "Skill name" }).fill(name);
  await draft.getByRole("button", { name: "Cancel draft" }).click();
  assert.equal(await readSkill(), undefined, "cancel does not write a skill");

  await action.click();
  await draft.getByRole("textbox", { name: "Skill name" }).fill(name);
  const instructions = draft.getByRole("textbox", { name: "Skill instructions" });
  assert.match(await instructions.inputValue(), /npm test/);
  const extra = "Confirm the release note matches the approved scope.";
  await instructions.fill((await instructions.inputValue()) + "\n\n" + extra);
  await draft.getByRole("button", { name: "Review skill", exact: true }).click();
  const preview = page.getByRole("dialog", { name: "Review skill", exact: true });
  await preview.getByText(extra, { exact: true }).waitFor();
  assert.equal(await readSkill(), undefined, "preview does not write a skill");
  await preview.getByRole("button", { name: "Save skill", exact: true }).click();
  const saved = page.getByRole("dialog", { name: "Skill saved" });
  const library = await saved.getByRole("link", { name: "Open My skills" }).getAttribute("href");
  await saved.getByRole("button", { name: "Close", exact: true }).last().click();
  const skill = await readSkill();
  const runId = await review.getAttribute("data-task-run-id");
  assert.equal(skill.sourceRef.taskRunId, runId);
  assert.equal(skill.sourceRef.threadId, decodeURIComponent(new URL(runChat, origin).pathname.split("/").at(-1)));
  assert.equal(skill.sourceRef.taskId, new URL(page.url()).hash.slice(1));
  assert.ok(skill.body.includes(extra));
  return { name, library, runId, runChat, body: skill.body };
}

async function reopenVerifiedRunSkill(page, origin, skill) {
  const library = await page.context().newPage();
  try {
    await library.goto(new URL(skill.library, origin).href);
    await library.getByRole("button", { name: skill.name, exact: true }).click();
    assert.equal(await library.getByRole("textbox", { name: "SKILL.md" }).inputValue(), skill.body);
    const sourceLink = library.getByRole("link", { name: "Open source run", exact: true });
    await sourceLink.click();
    const source = library.getByTestId("task-run-review");
    await source.getByText("npm test", { exact: true }).waitFor();
    assert.equal(await source.getAttribute("data-task-run-id"), skill.runId, "source opens the original run after a revision");
    assert.equal(await source.getByText("npm run test:revision", { exact: true }).count(), 0);
    assert.equal(await source.getByRole("link", { name: "Open run chat" }).getAttribute("href"), skill.runChat);
  } finally {
    await library.close();
  }
}

async function smokeGoal(page, origin, retryAttempts) {
  const { input, send, submit } = composer(page);
  await page.goto(origin + "/orbit/work?tab=board");
  const newGoal = page.getByRole("button", { name: "New goal", exact: true });
  const goalText = page.getByLabel("What should be reached?");
  await newGoal.click();
  await goalText.fill("Discarded draft");
  await goalText.press("Escape");
  await goalText.waitFor({ state: "detached" });
  await page.waitForFunction((trigger) => document.activeElement === trigger, await newGoal.elementHandle());
  await newGoal.press("Enter");
  assert.equal(await goalText.inputValue(), "");
  await page.keyboard.press("Escape");
  const { repo, checkout } = await addReviewCheckout(page, origin);
  await goalText.fill("Smoke release goal");
  await page.getByRole("button", { name: "Start", exact: true }).click();
  await input.waitFor();
  assert.match(await input.innerText(), /Goal: Smoke release goal/);
  assert.equal(await page.locator("[data-empty-chat-backdrop]").count(), 0);
  await capture(page, "draft");
  await submit();
  await page.waitForURL((url) => !url.pathname.startsWith("/draft/"));
  const ownerChat = page.url();
  await page.getByText("Review the pending team in Agents.", { exact: true }).waitFor();

  await page.goto(origin + "/orbit/agents");
  const pair = page.getByRole("region", { name: "Proposed agents" });
  await pair.getByText("Smoke Writer reports to Smoke Manager").waitFor({ timeout: 60_000 });
  await capture(page, "team");
  await pair.getByRole("button", { name: "Approve both" }).click();
  await pair.waitFor({ state: "hidden" });
  const agents = await page.request.get(origin + "/orbit/api/agents");
  assert.equal(agents.ok(), true);
  const { items } = await agents.json();
  const manager = items.find((agent) => agent.name === "Smoke Manager");
  assert.ok(manager);
  const writer = items.find((agent) => agent.name === "Smoke Writer");
  assert.equal(writer?.reportsTo, manager.id);
  const usageFixture = process.argv.includes("--skill-usage");
  const skillName = "Release note rubric";
  const unusedSkillName = "Unassigned release notes";
  const agentEndpoint = origin + "/orbit/api/agents/" + encodeURIComponent(writer.id);
  async function assignSkills(skillIds) {
    const response = await page.request.patch(agentEndpoint, { headers: { origin }, data: { skillIds } });
    assert.equal(response.status(), 200);
  }
  if (usageFixture) {
    const endpoint = origin + "/orbit/api/skills";
    const used = await page.request.post(endpoint, {
      headers: { origin }, data: { name: skillName, description: "Check releases", body: "Use the blue release rubric for this fixture." },
    });
    assert.equal(used.status(), 201);
    const unused = await page.request.post(endpoint, {
      headers: { origin }, data: { name: unusedSkillName, description: "Unassigned", body: "This must stay out of the run." },
    });
    assert.equal(unused.status(), 201);
    await assignSkills([(await used.json()).id]);
  }
  console.log("Approved the manager and worker together.");

  await page.goto(ownerChat);
  await send("Prepare and verify the smoke release with the project team.");
  await page.getByText(/Started\. Smoke Manager now works/).first().waitFor();
  await page.goto(origin + "/orbit/work?tab=board");
  const split = page.locator('[data-goal-status="approved"]').first();
  await split.waitFor({ timeout: 30_000 });
  await capture(page, "board");
  await page.getByRole("button", { name: "Smoke release goal", exact: true }).click();
  await page.getByRole("button", { name: "Open chat", exact: true }).click();
  await page.waitForURL(url => !url.pathname.startsWith("/orbit/work"));
  const managerChat = page.url();
  const trace = page.getByRole("navigation", { name: "Assignment handoffs" });
  const copyRow = trace.getByRole("button", { name: /Smoke Writer 2.*Review release checklist/ });
  await copyRow.waitFor({ timeout: 35_000 });
  await trace.getByText(/^Last update /).first().waitFor();
  await capture(page, "team-handoff");
  await copyRow.click();
  await page.getByRole("heading", { name: "Smoke Writer 2 chat" }).waitFor();
  await page.getByRole("button", { name: "Reply to Smoke Writer 2" }).click();
  const direct = page.getByRole("textbox", { name: "Message Smoke Writer 2" });
  await direct.fill("Room direct copy");
  const agentChat = page.getByRole("region", { name: "Smoke Writer 2 conversation" });
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await agentChat.getByText("Room direct reply: copy.", { exact: true }).waitFor({ timeout: 30_000 });
  assert.equal(await agentChat.getByText("Room direct copy", { exact: true }).count(), 1);
  assert.doesNotMatch(await agentChat.innerText(), /You report to Smoke Manager|Reply to the owner in this room/);
  await capture(page, "agent-conversation");
  await page.getByRole("button", { name: "Replay conversation" }).click();
  const replay = page.getByRole("region", { name: "Conversation replay" });
  await replay.getByRole("slider", { name: "Replay event" }).press("End");
  // A checkpoint can legitimately follow the reply. Select the last reply
  // from the copy, then assert its exact body rather than assuming it is last.
  const timeline = replay.getByRole("navigation", { name: "Replay timeline" });
  await timeline.getByRole("button", { name: /Reply · Smoke Writer 2/ }).last().click();
  await replay.getByText("Room direct reply: copy.", { exact: true }).waitFor();
  assert.equal(await direct.count(), 0);
  await capture(page, "team-replay");
  await replay.getByRole("button", { name: "Return to live" }).click();
  await page.getByRole("button", { name: "Reply to Smoke Writer 2" }).waitFor();
  await trace.getByRole("button", { name: "Team chat" }).click();
  await capture(page, "team-activity");
  const roster = await (await page.request.get(origin + "/orbit/api/agents")).json();
  assert.ok(roster.items.some(agent => agent.name === "Smoke Writer 2" && agent.reportsTo === manager.id));
  const details = page.getByRole("button", { name: "Toggle thread details panel" });
  if (await details.getAttribute("aria-pressed") !== "true") await details.click();
  const deliveryBeforeReview = page.getByRole("region", { name: "Delivery" });
  const verified = deliveryBeforeReview.getByRole("listitem").filter({ hasText: "Draft smoke release notes" });
  await verified.getByText("Verified", { exact: true }).waitFor({ timeout: 35_000 });
  const reviewLink = verified.getByRole("link", { name: "Open task review" });
  const reviewHref = await reviewLink.getAttribute("href");
  let runCheckout;
  const reviewPage = await page.context().newPage();
  try {
    await reviewPage.goto(new URL(reviewHref, origin).href);
    const review = reviewPage.getByTestId("task-run-review");
    await review.getByText("npm test", { exact: true }).waitFor();
    runCheckout = await review.getByLabel("Run checkout").innerText();
    assert.notEqual(await realpath(runCheckout), await realpath(checkout),
      "the specialist verifies changes in its own worktree");
    assert.equal(await readFile(join(runCheckout, ".orbit-review-fixture"), "utf8"), "");
    await review.getByText("Passed", { exact: true }).waitFor();
    const patch = review.getByLabel("Recorded run diff");
    await patch.waitFor();
    assert.match(await patch.innerText(), /\+Reviewed release notes/);
    const runChat = await review.getByRole("link", { name: "Open run chat" }).getAttribute("href");
    const runId = await review.getAttribute("data-task-run-id");
    if (process.argv.includes("--stage-native-review")) {
      console.log(`Native review fixture: ${JSON.stringify({ data, checkout: runCheckout, chatPath: new URL(runChat, origin).pathname })}`);
      return;
    }
    if (usageFixture) {
      const included = review.getByRole("list", { name: "Skills included in this run" });
      await included.getByText(skillName, { exact: true }).waitFor();
      assert.equal(await included.getByRole("listitem").count(), 1);
    }
    const skill = process.argv.includes("--run-skill") ? await saveVerifiedRunSkill(reviewPage, origin, review, runChat) : null;
    const home = await page.context().newPage();
    try {
      await home.goto(origin + "/orbit/dashboard");
      const graph = home.getByTestId("orchestration-graph");
      await graph.getByText("Draft smoke release notes", { exact: true }).first().waitFor();
      await graph.getByRole("button", { name: "Zoom in graph" }).click();
      await graph.getByText("110%", { exact: true }).waitFor();
      await graph.getByRole("button", { name: "Reset graph zoom" }).click();
      await capture(home, "home-graph");
      await home.getByRole("button", { name: /^What needs you/ }).click();
      const queue = home.getByTestId("needs-you");
      const approval = queue.getByRole("listitem").filter({ hasText: "Draft smoke release notes" });
      await approval.getByText("Location and checks", { exact: true }).click();
      await approval.getByText("npm test", { exact: true }).waitFor();
      await approval.getByText("1 passed", { exact: true }).waitFor();
      assert.equal(await approval.getByLabel("Run checkout").innerText(), runCheckout);
      const chat = approval.getByRole("link", { name: "Open chat for Draft smoke release notes" });
      assert.equal(await chat.getAttribute("href"), runChat);
      assert.equal(await approval.getByRole("link", { name: "Review task Draft smoke release notes" }).getAttribute("href"), reviewHref);
      await home.keyboard.press("Escape");
      await queue.waitFor({state:"hidden"});
      assert.ok(await home.getByRole("heading", { name: "Git activity", exact: true }).evaluate((heading) =>
        Boolean(heading.compareDocumentPosition(document.querySelector('[data-testid="needs-you-block"]')) & Node.DOCUMENT_POSITION_PRECEDING)));
      const calendar = home.getByTestId("heatmap").getByRole("list", { name: /Commits in the last/ });
      await calendar.getByRole("listitem").nth(364).waitFor();
      const cells = await calendar.getByRole("listitem").evaluateAll((items) => ({
        days: items.length,
        rows: new Set(items.map((item) => item.getBoundingClientRect().top)).size,
        active: items.some((item) => item.getAttribute("data-level") !== "0"),
      }));
      assert.deepEqual(cells, { days: 365, rows: 7, active: true });
      await home.setViewportSize({ width: 960, height: 900 });
      await home.waitForFunction(() => {
        const calendar = document.querySelector('[data-testid="heatmap"]');
        const days = calendar?.querySelectorAll("li").length ?? 0;
        return days > 84 && days < 365;
      });
      assert.ok(await calendar.evaluate((grid) =>
        grid.getBoundingClientRect().width >= grid.closest('[data-testid="heatmap"]').clientWidth - 48));
      await home.setViewportSize({ width: 1440, height: 900 });
      await calendar.getByRole("listitem").nth(364).waitFor();
      await home.getByRole("button", { name: /^What needs you/ }).click();
      await capture(home, "home-review-queue");
      await chat.click();
      await home.waitForURL(new URL(runChat, origin).href);
      await home.getByText(/Full conversation ending/).first().waitFor();
      if (usageFixture) await home.getByText("Orbit skill instructions reached this run.", { exact: true }).first().waitFor();
    } finally {
      await home.close();
    }
    const dialog = reviewPage.getByRole("dialog", { name: "Task" });
    assert.equal(await dialog.evaluate((element) => getComputedStyle(element).borderInlineStartWidth), "1px");
    assert.equal((await dialog.boundingBox()).y, 0);
    await reviewPage.evaluate(() => document.documentElement.classList.add("tauri-overlay"));
    try {
      await reviewPage.waitForFunction(() => {
        const top = parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--orbit-titlebar-h"));
        return top > 0 && ["sheet-popup", "sheet-viewport"].every((slot) => {
          const rect = document.querySelector(`[data-slot="${slot}"]`)?.getBoundingClientRect();
          return rect?.top === top && rect.bottom === innerHeight;
        });
      });
    } finally {
      await reviewPage.evaluate(() => document.documentElement.classList.remove("tauri-overlay"));
    }
    assert.ok(await dialog.evaluate((element) => {
      const shadow = getComputedStyle(element).boxShadow;
      return shadow === "none" || /^(?:rgba\(0, 0, 0, 0\) 0px 0px 0px 0px(?:, )?)+$/.test(shadow);
    }));
    if (usageFixture) await assignSkills([]);
    const fromChat = process.argv.includes("--chat-run-review");
    let reviewSurface = review;
    let chatReviewPage;
    if (fromChat) {
      chatReviewPage = await page.context().newPage({});
      await chatReviewPage.setViewportSize({ width: 960, height: 840 });
      await chatReviewPage.goto(new URL(runChat, origin).href);
      const chatDrawer = chatReviewPage.getByRole("dialog", { name: "Task run review", exact: true });
      await chatDrawer.getByText("npm test", { exact: true }).waitFor();
      // The deep link pins the original run. Open the live review to follow its revision.
      await chatReviewPage.keyboard.press("Escape");
      await chatDrawer.waitFor({ state: "hidden" });
      const teamSheet = chatReviewPage.locator('[data-slot="sheet-popup"]').filter({
        has: chatReviewPage.getByRole("navigation", { name: "Assignment handoffs" }),
      });
      if (await teamSheet.isVisible()) {
        await chatReviewPage.keyboard.press("Escape");
        await teamSheet.waitFor({ state: "hidden" });
      }
      await chatReviewPage.getByRole("button", { name: "Review run", exact: true }).click();
      reviewSurface = chatDrawer.getByTestId("task-run-review");
      assert.equal(await reviewSurface.getAttribute("data-task-run-id"), runId);
      await reviewSurface.getByText("npm test", { exact: true }).waitFor();
      assert.equal(await reviewSurface.getByLabel("Run checkout").innerText(), runCheckout);
      assert.match(await reviewSurface.getByLabel("Recorded run diff").innerText(), /\+Reviewed release notes/);
      await capture(chatReviewPage, "chat-run-review");
    }
    await reviewSurface.getByRole("button", { name: "Request changes", exact: true }).click();
    await reviewSurface.getByLabel("What should change?").fill("Replace the text with Revised release notes and rerun the tests.");
    await reviewSurface.getByRole("button", { name: "Send feedback", exact: true }).click();
    if (chatReviewPage) {
      await reviewSurface.getByText("npm run test:revision", { exact: true }).waitFor({ timeout: 30_000 });
      assert.equal(await reviewSurface.getByText("npm test", { exact: true }).count(), 0);
      assert.equal(await reviewSurface.getByLabel("Run checkout").innerText(), runCheckout);
      assert.match(await reviewSurface.getByLabel("Recorded run diff").innerText(), /\+Revised release notes/);
      assert.equal(new URL(chatReviewPage.url()).pathname, new URL(runChat, origin).pathname);
    }
    await review.getByText("Revision diff", { exact: true }).waitFor({ timeout: 30_000 });
    await review.getByText("npm run test:revision", { exact: true }).waitFor();
    assert.equal(await review.getByText("npm test", { exact: true }).count(), 0);
    assert.equal(await review.getByLabel("Run checkout").innerText(), runCheckout);
    const revisionChat = new URL(await review.getByRole("link", { name: "Open run chat" }).getAttribute("href"), origin);
    assert.equal(revisionChat.pathname, new URL(runChat, origin).pathname);
    assert.equal(revisionChat.searchParams.get("run"), await review.getAttribute("data-task-run-id"));
    assert.match(await patch.innerText(), /\+Revised release notes/);
    await review.getByText("Passed", { exact: true }).waitFor();
    const approve = reviewSurface.getByRole("button", { name: "Approve work · Mark done" });
    await approve.click();
    await approve.waitFor({ state: "hidden" });
    await reviewPage.reload();
    await review.getByText("npm run test:revision", { exact: true }).waitFor();
    assert.equal(await review.getByRole("button", { name: "Approve work · Mark done" }).count(), 0, "review approval persists on Work");
    if (chatReviewPage) {
      await chatReviewPage.close();
      console.log(`Chat review, revision and approval stayed on the original run chat and checkout in ${theme}.`);
    }
    if (skill) await reopenVerifiedRunSkill(reviewPage, origin, skill);
    if (usageFixture) {
      await review.getByText("No Orbit skills were included.", { exact: true }).waitFor();
      const library = await page.context().newPage();
      try {
        await library.goto(origin + "/orbit/library?tab=skills&skillView=mine");
        const usage = library.getByRole("region", { name: "Skill usage" });
        await library.getByRole("button", { name: unusedSkillName, exact: true }).click();
        await usage.getByText("No recorded runs", { exact: false }).waitFor();
        await library.getByRole("button", { name: skillName, exact: true }).click();
        const usedAt = await usage.locator("p time").getAttribute("datetime");
        assert.ok(usedAt && Number.isFinite(Date.parse(usedAt)), "Last used has a run date");
        await usage.getByText("2 runs", { exact: true }).click();
        await usage.getByRole("link", { name: "Review release checklist", exact: true }).waitFor();
        await usage.getByRole("link", { name: "Draft smoke release notes", exact: true }).click();
        const source = library.getByTestId("task-run-review");
        await source.getByText(skillName, { exact: true }).waitFor();
        assert.equal(await source.getAttribute("data-task-run-id"), runId);
        assert.equal(await source.getByText("npm run test:revision", { exact: true }).count(), 0);
      } finally {
        await library.close();
      }
      console.log(`Skill instructions, run history and Last used passed in ${theme}.`);
    }
  } finally {
    await reviewPage.close();
  }
  assert.equal(await readFile(join(runCheckout, "release-notes.txt"), "utf8"), "Revised release notes\n");
  assert.equal(await readFile(join(repo, "release-notes.txt"), "utf8"), "Draft release notes\n");
  await page.getByRole("link", { name: "Open Smoke release goal on the Board" }).press("Enter");
  const drawer = page.getByRole("dialog", { name: "Task" });
  await drawer.locator('[data-goal-status="approved"]').waitFor();
  await page.reload();
  await drawer.locator('[data-goal-status="approved"]').waitFor();
  assert.equal(await drawer.getByRole("button", { name: /^Approve (Draft|Review) / }).count(), 0);
  await checkExpandedDrawerGrip(page, drawer);
  await capture(page, "board-delivery");
  await page.getByRole("button", { name: "Open chat", exact: true }).click();
  const detail = page.getByRole("button", { name: "Toggle thread details panel" });
  if (await detail.getAttribute("aria-pressed") !== "true") await detail.click();
  await page.getByRole("region", { name: "Delivery" }).getByText("Complete: 1 of 2 parts verified").waitFor({ timeout: 35_000 });
  const delivery = page.getByRole("region", { name: "Delivery" });
  await delivery.getByText("Reported done", { exact: true }).waitFor();
  if (process.argv.includes("--run-skill")) {
    const reported = delivery.getByRole("listitem").filter({ hasText: "Review release checklist" });
    const href = await reported.getByRole("link", { name: "Open task review" }).getAttribute("href");
    const unverified = await page.context().newPage();
    try {
      await unverified.goto(new URL(href, origin).href);
      const review = unverified.getByTestId("task-run-review");
      await review.getByText("Reported done", { exact: true }).waitFor();
      assert.equal(await review.getByRole("button", { name: "Draft skill from run" }).count(), 0);
    } finally {
      await unverified.close();
    }
    console.log(`Verified run → review → Library → original run passed in ${theme}.`);
  }
  const approvedTaskId = new URL(reviewHref, origin).hash.slice(1);
  const approvedTask = await page.request.get(`${origin}/orbit/api/tasks/${encodeURIComponent(approvedTaskId)}`);
  assert.equal((await approvedTask.json()).state, "done", "a later delegated task leaves the approved task done");
  await capture(page, "delivery");
  const conversation = page.getByRole("region", { name: "Group chat" });
  const openGroupChat = async () => {
    const toggle = page.getByRole("button", { name: "Toggle right panel" }).first();
    if (await toggle.getAttribute("aria-pressed") !== "true") await toggle.click();
    if (await conversation.isVisible()) return;
    await page.getByRole("button", { name: "Add panel surface" }).click();
    await page.getByRole("menuitem", { name: /Team activity/ }).click();
  };
  await openGroupChat();
  await page.setViewportSize({ width: 960, height: 800 });
  await page.evaluate(() => document.documentElement.classList.add("tauri-overlay"));
  try {
    const sheet = page.locator('[data-slot="sheet-popup"]').filter({ has: conversation });
    await sheet.waitFor();
    await page.waitForFunction(() => {
      const chrome = parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--orbit-titlebar-h"));
      const popup = document.querySelector('[data-slot="sheet-popup"]');
      return popup?.getBoundingClientRect().top === chrome && popup.getBoundingClientRect().bottom === innerHeight;
    });
  } finally {
    await page.evaluate(() => document.documentElement.classList.remove("tauri-overlay"));
    await page.setViewportSize({ width: 1440, height: 900 });
  }
  await conversation.getByText(/Full conversation ending/).first().waitFor();
  await conversation.getByRole("link", { name: "Smoke Writer" }).first().waitFor();
  await capture(page, "evidence");
  await page.goto(ownerChat);
  await page.getByText("The manager's later report reached the owner.", { exact: true }).first().waitFor();
  await page.getByRole("button", { name: "Chats", exact: true }).click();
  const chatSearch = page.getByRole("combobox", { name: "Search threads" });
  await chatSearch.fill("Smoke release goal");
  await page.locator("#sidebar-thread-search-results").getByRole("option").first().waitFor();
  await capture(page, "chat-search");
  await page.getByRole("button", { name: "Clear thread search" }).click();
  assert.equal(await chatSearch.inputValue(), "");
  await send("Check smoke delivery.");
  await page.getByText(/COMPLETE: 1 part is Verified, 1 part is only Reported done/).last().waitFor();
  await page.waitForFunction(async () => {
    const tasks = await fetch("/orbit/api/tasks");
    if (!tasks.ok) return false;
    const { items: board } = await tasks.json();
    const goalTask = board.find((task) => task.title === "Smoke release goal");
    const workerTask = board.find((task) => task.title === "Draft smoke release notes");
    return goalTask !== undefined &&
      workerTask?.parentId === goalTask.id && workerTask.state === "done";
  }, null, { polling: 500 });
  const roomPrompt = "Room check " + (theme === "void" ? "Void" : "Daylight");
  await page.goto(managerChat);
  await openGroupChat();
  // After a reload the room can mount before the worker projections arrive.
  // Wait for this goal's prior reply and the intended audience before entering a broadcast.
  await conversation.getByText("Room direct reply: copy.", { exact: true }).waitFor();
  const openReplies = () => page.getByRole("button", { name: "Reply to Everyone", exact: true }).click();
  await openReplies();
  const recipients = page.getByRole("combobox", { name: "Recipients" });
  await recipients.getByRole("option", { name: "Everyone · 3 agents" }).waitFor({ state: "attached" });
  assert.equal(await recipients.inputValue(), "");
  const roomInput = page.getByRole("textbox", { name: "Message the room" });
  await roomInput.fill(roomPrompt);
  assert.equal(await roomInput.inputValue(), roomPrompt);
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await conversation.getByText(roomPrompt, { exact: true }).waitFor();
  const roomReplies = conversation.getByText(roomPrompt.replace("Room check", "Room reply received in") + ".", { exact: true });
  await roomReplies.nth(2).waitFor({ timeout: 30000 });
  assert.equal(await conversation.getByText(roomPrompt, { exact: true }).count(), 1);
  const roomStates = (text) => conversation.getByRole("listitem")
    .filter({ has: page.getByText(text, { exact: true }) })
    .getByRole("list", { name: "Agent run status" }).getByRole("listitem");
  const sendToRoom = async (text) => {
    await page.getByRole("textbox", { name: "Message the room" }).fill(text);
    await page.getByRole("button", { name: "Send", exact: true }).click();
  };

  await conversation.getByRole("button", { name: "Reply to Manager", exact: true }).last().click();
  assert.equal(await recipients.locator("option:checked").textContent(), "Manager");
  await sendToRoom("Room direct hold");
  await roomStates("Room direct hold").filter({ hasText: /^Manager · Working$/ }).waitFor();
  await recipients.selectOption({ label: "Manager" });
  await sendToRoom("Room direct queued");
  await roomStates("Room direct queued").filter({ hasText: /^Manager · Queued$/ }).waitFor();
  await page.reload();
  await openGroupChat();
  await conversation.getByText("Room direct reply: hold.", { exact: true }).waitFor({ timeout: 30000 });
  await conversation.getByText("Room direct reply: queued.", { exact: true }).waitFor({ timeout: 30000 });
  for (const name of ["hold", "queued"]) {
    const states = roomStates(`Room direct ${name}`);
    assert.equal(await states.count(), 1, "only the addressed agent receives the post");
    await states.filter({ hasText: /Manager · Completed/ }).waitFor();
    assert.equal(await conversation.getByText(`Room direct reply: ${name}.`, { exact: true }).count(), 1);
  }

  await openReplies();
  await recipients.selectOption("");
  await sendToRoom("Room retry check");
  await page.getByText(/Fixture rejected one delivery/).waitFor();
  const retryReplies = conversation.getByText("Room retry reply.", { exact: true });
  await retryReplies.nth(1).waitFor();
  await page.reload();
  await openGroupChat();
  await page.getByText(/Fixture rejected one delivery/).waitFor();
  await retryReplies.nth(1).waitFor();
  assert.equal(await retryReplies.count(), 2);
  await page.getByRole("button", { name: /Retry delivery to / }).click();
  await retryReplies.nth(2).waitFor({ timeout: 30000 });
  assert.equal(retryAttempts.length, 4);
  assert.equal(retryAttempts[3].threadId, retryAttempts[0].threadId);
  assert.notEqual(retryAttempts[3].threadId, retryAttempts[1].threadId);
  assert.equal(retryAttempts[3].messageId, retryAttempts[0].messageId);
  assert.equal(retryAttempts[3].commandId, retryAttempts[0].commandId);
  assert.equal(await conversation.getByText("Room retry check", { exact: true }).count(), 1);
  assert.equal(page.url(), managerChat);
  console.log("The room broadcast, queued a targeted reply, and retried one delivery after reload.");
}

async function smokeKnowledge(page, origin) {
  const agentsUrl = origin + "/orbit/api/agents";
  const agent = await page.request.post(agentsUrl, {
    headers: { origin },
    data: { name: "Review Scout", role: "Reviewer", soul: "Check the release notes." },
  });
  assert.equal(agent.status(), 201);
  const { id: agentId, soul } = await agent.json();
  const readSoul = async () => (await (await page.request.get(`${agentsUrl}/${agentId}`)).json()).soul;
  const facts = async () => (await (await page.request.get(origin + "/orbit/api/memory/items")).json()).items;
  const suggestions = page.getByRole("region", { name: "Suggestions", exact: true });
  await page.setViewportSize({ width: 960, height: 840 });
  await page.goto(origin + "/new?prompt=Prepare%20the%20layout%20fixture");
  await composer(page).submit();
  await page.getByText("Ready for the layout test.", { exact: true }).waitFor();
  const chat = page.url();
  const draft = page.getByRole("dialog", { name: "Suggest from chat", exact: true });
  const openDraft = async () => {
    const title = page.getByRole("button", { name: /^Thread actions for / });
    const action = page.getByRole("menuitem", { name: "Suggest from chat", exact: true });
    const find = page.getByRole("menuitem", { name: "Find in thread", exact: true });
    // A fresh page can render the thread shell before its operate scope arrives.
    // Reopen the menu if its first snapshot was taken while the session was still loading.
    for (let attempt = 0; attempt < 8; attempt += 1) {
      await title.click();
      if (await action.waitFor({ timeout: 1000 }).then(() => true, () => false)) {
        await action.click();
        await draft.waitFor();
        return;
      }
      await page.keyboard.press("Escape");
      await find.waitFor({ state: "hidden" });
    }
    throw new Error("The chat actions never gained its suggestion action.");
  };

  const fact = "Release notes are reviewed on Thursdays.";
  await openDraft();
  await draft.getByRole("textbox", { name: "Proposed fact" }).fill(fact);
  await draft.getByRole("button", { name: "Queue for review" }).click();
  await draft.getByRole("status").filter({ hasText: "Queued for review" }).waitFor();
  assert.equal((await facts()).length, 0);
  await draft.getByRole("link", { name: "Open Memory" }).click();
  await suggestions.getByText(fact, { exact: true }).waitFor();
  assert.equal(await suggestions.getByRole("button", { name: "Keep fact" }).count(), 0);
  await suggestions.getByRole("button", { name: "Review" }).click();
  const review = page.getByRole("dialog", { name: "Review memory suggestion" });
  await review.getByText(fact, { exact: true }).waitFor();
  const memoryOrigin = review.getByRole("link").first();
  assert.equal(new URL(await memoryOrigin.getAttribute("href"), origin).pathname, new URL(chat).pathname);
  await memoryOrigin.click();
  await page.waitForURL(chat);
  await page.goto(origin + "/orbit/memory?tab=facts");
  await suggestions.getByRole("button", { name: "Review" }).click();
  await review.getByRole("button", { name: "Keep fact", exact: true }).click();
  await page.getByText("Kept.", { exact: true }).waitFor();
  assert.equal((await facts())[0]?.sourceRef?.threadId, decodeURIComponent(new URL(chat).pathname.split("/").at(-1)));
  await page.getByRole("button", { name: "Undo", exact: true }).click();
  await suggestions.getByText(fact, { exact: true }).waitFor();
  assert.equal((await facts()).length, 0);
  await suggestions.getByRole("button", { name: "Review" }).click();
  await review.getByRole("button", { name: "Decline", exact: true }).click();
  await suggestions.waitFor({ state: "hidden" });

  await page.goto(chat);
  await openDraft();
  await draft.getByRole("combobox", { name: "Suggestion type" }).selectOption("soul");
  await draft.getByRole("combobox", { name: "Target" }).selectOption({ label: "Review Scout" });
  const updated = soul + "\nCheck the CI result.";
  await draft.getByRole("textbox", { name: "Proposed text" }).fill(updated);
  await draft.getByRole("textbox", { name: "Reason for the change" }).fill("The release chat identified a missing verification step.");
  await draft.getByRole("button", { name: "Queue for review" }).click();
  await draft.getByRole("link", { name: "Open Work inbox" }).click();
  const waiting = page.getByRole("heading", { name: "Improvements waiting for you (1)" });
  await waiting.waitFor();
  assert.equal(await readSoul(), soul);
  assert.equal(await page.getByRole("button", { name: "Approve", exact: true }).count(), 0);
  await page.getByRole("button", { name: "Review", exact: true }).click();
  const panel = page.getByRole("dialog", { name: "Review Scout (soul)" });
  await panel.getByText("+ Check the CI result.", { exact: true }).waitFor();
  assert.equal(new URL(await panel.getByRole("link").first().getAttribute("href"), origin).pathname, new URL(chat).pathname);
  await panel.getByRole("button", { name: "Approve", exact: true }).click();
  await page.getByRole("heading", { name: "Improvements applied (1)" }).waitFor();
  assert.equal(await readSoul(), updated);
  if (await panel.isVisible()) await panel.getByRole("button", { name: "Close", exact: true }).last().click();
  await page.getByRole("button", { name: "Revert", exact: true }).click();
  await page.getByRole("button", { name: "Revert it", exact: true }).click();
  await page.getByRole("heading", { name: "Improvements applied (1)" }).waitFor({ state: "hidden" });
  assert.equal(await readSoul(), soul);
  await capture(page, "knowledge-reviewed");
  console.log(`Memory and Improver review, source links, undo and revert verified in ${theme}.`);
}

async function smokeSkillCleanup(page, origin) {
  const api = async (method, path, data) => {
    const result = await page.request.fetch(origin + "/orbit/api" + path, { method, headers: { origin }, data });
    assert.ok(result.ok(), `${method} ${path} returned ${result.status()}: ${await result.text()}`);
    return result.status() === 204 ? null : result.json();
  };
  const sourceText = "Verify the release notes against the ticket.";
  const targetText = "Check the diff before approval.";
  const source = await api("POST", "/skills", { name: "Release notes check", description: "Review release notes", body: sourceText });
  const target = await api("POST", "/skills", { name: "Review procedure", description: "Review the patch", body: targetText });
  await api("POST", "/skills", { name: "Duplicate procedure", description: "Same check", body: targetText });
  await api("POST", "/skills", { name: "Retired report", description: "Old procedure", body: "File the old report." });
  const writer = await api("POST", "/agents", { name: "Release writer", role: "Write release notes" });
  const auditor = await api("POST", "/agents", { name: "Patch auditor", role: "Review patches" });
  await api("PATCH", `/agents/${writer.id}`, { skillIds: [source.id] });
  await api("PATCH", `/agents/${auditor.id}`, { skillIds: [target.id] });
  await api("POST", "/workflows", {
    name: "Publish workflow", trigger: { kind: "manual" },
    steps: [{ id: "write", agentId: writer.id, prompt: "Prepare the notes." }],
  });
  await api("POST", "/routines", {
    name: "Patch check routine", schedule: "daily at 9:00 AM", prompt: "Review the patch.", agentId: auditor.id,
  });

  const inbox = origin + "/orbit/work?tab=inbox";
  const library = origin + "/orbit/library?tab=skills&skillView=mine";
  const sourceRow = () => page.getByRole("button", { name: /^Release notes check(?:\s*Archived)?$/ });
  const targetRow = () => page.getByRole("button", { name: "Review procedure", exact: true });
  const affected = (panel, name) => panel.getByRole("region", { name });
  const restore = async () => {
    await sourceRow().click();
    await page.getByRole("button", { name: "Restore skill", exact: true }).click();
    await page.getByRole("button", { name: "Restore it", exact: true }).click();
    await page.getByRole("button", { name: "Propose archive", exact: true }).waitFor();
  };
  await page.setViewportSize({ width: 960, height: 840 });
  await page.goto(inbox);
  await page.getByRole("button", { name: "Suggest skill cleanup" }).click();
  await page.getByRole("button", { name: "Review Merge Duplicate procedure into Review procedure", exact: true }).waitFor();
  await page.getByRole("button", { name: "Review Archive Retired report", exact: true }).waitFor();
  assert.equal((await api("GET", `/skills/${encodeURIComponent(source.id)}`)).archived, undefined);

  await page.goto(library);
  await sourceRow().click();
  await page.getByRole("button", { name: "Propose archive", exact: true }).click();
  const archiveForm = page.getByRole("dialog", { name: "Propose skill archive" });
  await archiveForm.getByRole("textbox", { name: "Reason" }).fill("Pause this release checklist.");
  await archiveForm.getByRole("button", { name: "Send to Improver" }).click();
  await archiveForm.getByRole("link", { name: "Open Work inbox" }).click();
  await page.getByRole("button", { name: "Review Archive Release notes check", exact: true }).click();
  const archive = page.getByRole("dialog", { name: "Archive Release notes check", exact: true });
  await affected(archive, "Affected agents").getByText(/Release writer/).waitFor();
  await affected(archive, "Affected automations").getByText(/Publish workflow/).waitFor();
  assert.equal(await affected(archive, "Affected automations").getByText(/Patch check routine/).count(), 0);
  assert.equal((await api("GET", `/skills/${encodeURIComponent(source.id)}`)).archived, undefined);
  await archive.getByRole("button", { name: "Approve archive", exact: true }).click();
  await archive.waitFor({ state: "hidden" });

  await page.goto(library);
  await restore();
  assert.deepEqual((await api("GET", `/agents/${writer.id}`)).skillIds, [source.id]);
  await page.getByRole("button", { name: "Propose merge", exact: true }).click();
  const mergeForm = page.getByRole("dialog", { name: "Propose skill merge" });
  await mergeForm.getByRole("combobox", { name: "Merge into" }).selectOption({ label: target.name });
  await mergeForm.getByRole("textbox", { name: "Reason" }).fill("Keep one review procedure for all release checks.");
  await mergeForm.getByRole("button", { name: "Send to Improver" }).click();
  await mergeForm.getByRole("link", { name: "Open Work inbox" }).click();
  await page.getByRole("button", { name: "Review Merge Release notes check into Review procedure", exact: true }).click();
  const merge = page.getByRole("dialog", { name: "Merge Release notes check into Review procedure", exact: true });
  await affected(merge, "Affected agents").getByText(/Patch auditor/).waitFor();
  await affected(merge, "Affected agents").getByText(/Release writer/).waitFor();
  await affected(merge, "Affected automations").getByText(/Publish workflow/).waitFor();
  await affected(merge, "Affected automations").getByText(/Patch check routine/).waitFor();
  await merge.getByText(sourceText, { exact: false }).waitFor();
  await merge.getByText(targetText, { exact: false }).waitFor();
  await merge.getByRole("button", { name: "Approve merge", exact: true }).click();
  await merge.waitFor({ state: "hidden" });

  await page.goto(library);
  await targetRow().click();
  await page.getByText("Instructions with merged skills", { exact: true }).click();
  await page.getByText(sourceText, { exact: false }).waitFor();
  await restore();
  await targetRow().click();
  assert.equal(await page.getByText("Instructions with merged skills", { exact: true }).count(), 0);
  assert.equal((await api("GET", `/skills/${encodeURIComponent(target.id)}`)).body, targetText);
  console.log(`Improver suggestions, impact review, archive, merge and restore passed in ${theme}.`);
}

async function smokeSkillVersions(page, origin) {
  const api = async (method, path, data) => {
    const result = await page.request.fetch(origin + "/orbit/api" + path, { method, headers: { origin }, data });
    assert.ok(result.ok(), `${method} ${path} returned ${result.status()}: ${await result.text()}`);
    return result.json();
  };
  const skill = await api("POST", "/skills", {
    name: "Release checklist", description: "Original description", body: "Check the first result.",
  });
  const skillPath = `/skills/${encodeURIComponent(skill.id)}`;
  const writer = await api("POST", "/agents", { name: "Release writer", role: "Write release notes" });
  await api("PATCH", `/agents/${writer.id}`, { skillIds: [skill.id] });
  const workflow = await api("POST", "/workflows", {
    name: "Publish workflow", trigger: { kind: "manual" },
    steps: [{ id: "write", agentId: writer.id, prompt: "Prepare the notes." }],
  });
  const routine = await api("POST", "/routines", {
    name: "Release follow-up", schedule: "daily at 9:00 AM", prompt: "Check the notes.", agentId: writer.id,
  });
  await page.setViewportSize({ width: 960, height: 840 });
  const library = origin + "/orbit/library?tab=skills&skillView=mine";
  await page.goto(library);
  const result = page.getByRole("textbox", { name: "SKILL.md" });
  const name = page.getByRole("textbox", { name: "Name", exact: true });
  const description = page.getByRole("textbox", { name: "What it does (one line)" });
  const openHistory = () => page.getByRole("button", { name: "Version history", exact: true }).click();
  const history = page.getByRole("dialog", { name: "Skill version history" });
  const versions = history.getByRole("combobox", { name: "Compare with" });
  const save = () => page.getByRole("button", { name: "Save", exact: true }).click();
  await openHistory();
  await history.getByText("Earlier versions appear here after you save changes.").waitFor();
  await history.getByRole("button", { name: "Close", exact: true }).click();
  await name.fill("Checklist for release");
  await result.fill("Check the other result.");
  await save();
  await description.fill("Revised description");
  await save();
  await page.waitForFunction(async (path) => {
    const response = await fetch("/orbit/api" + path);
    return response.ok && (await response.json()).description === "Revised description";
  }, skillPath);
  await openHistory();
  await versions.selectOption("1");
  await history.getByText("+ Name: Release checklist", { exact: true }).waitFor();
  await history.getByText("- Description: Revised description", { exact: true }).waitFor();
  await history.getByText("+ Check the first result.", { exact: true }).waitFor();
  await capture(page, "skill-version-history");
  await history.getByRole("button", { name: "Restore this version", exact: true }).click();
  assert.equal((await api("GET", skillPath)).name, "Checklist for release");
  await history.getByRole("button", { name: "Confirm restore version", exact: true }).click();
  await history.waitFor({ state: "hidden" });
  const restored = await api("GET", skillPath);
  assert.deepEqual([restored.id, restored.name, restored.description, restored.body], [skill.id, skill.name, skill.description, skill.body]);
  assert.deepEqual((await api("GET", `/agents/${writer.id}`)).skillIds, [skill.id]);
  assert.equal((await api("GET", `/workflows/${workflow.id}`)).steps[0].agentId, writer.id);
  assert.equal((await api("GET", `/routines/${routine.id}`)).agentId, writer.id);
  await page.goto(library);
  await openHistory();
  await versions.selectOption("3");
  await history.getByText("+ Check the other result.", { exact: true }).waitFor();
  assert.equal((await api("GET", skillPath + "/versions")).items.length, 3);
  console.log(`Skill version comparison, restore, and assignment continuity passed in ${theme}.`);
}

async function smokeFirstChat(page, origin) {
  await page.setViewportSize({ width: 960, height: 840 });
  await page.getByRole("link", { name: "Connect a provider", exact: true }).waitFor();
  await page.getByTestId("orbit-logo").click();
  const setup = page.getByTestId("get-started");
  await setup.getByRole("heading", { name: "Connect a provider", exact: true }).waitFor();
  await setup.getByRole("button", { name: "Connect", exact: true }).click();
  const providerSetup = page.getByRole("region", { name: "Connect one provider", exact: true });
  await providerSetup.waitFor();
  assert.equal(await providerSetup.getByRole("button", { name: "Continue to chat", exact: true }).count(), 0);
  await page.getByRole("switch", { name: "Enable Codex", exact: true }).click();
  await page.getByRole("button", { name: "Continue to chat", exact: true }).click();
  await page.waitForURL(/\/draft\//);
  await composer(page).send("Hello Orbit, this is my first message.");
  await page.getByText("The fixture has received the result.", { exact: true }).waitFor();
  await capture(page, "first-chat-reply");

  await page.getByTestId("orbit-logo").click();
  const inOrder = (order) => page.getByRole("heading", { name: "Git activity", exact: true }).evaluate((heading, position) =>
    Boolean(heading.compareDocumentPosition(document.querySelector('[data-testid="needs-you-block"]')) &
      (position === "first" ? Node.DOCUMENT_POSITION_FOLLOWING : Node.DOCUMENT_POSITION_PRECEDING)), order);
  await page.getByText("All clear", { exact: true }).waitFor();
  assert.ok(await inOrder("last"));
  const task = await page.request.post(origin + "/orbit/api/tasks", { headers: { origin }, data: { title: "Review the first Orbit reply" } });
  assert.ok(task.ok(), await task.text());
  const { id } = await task.json();
  const review = await page.request.post(origin + "/orbit/api/tasks/" + id + "/run-lane", { headers: { origin }, data: { lane: "needs-you" } });
  assert.ok(review.ok(), await review.text());
  await page.getByRole("button", { name: "Briefing", exact: true }).click();
  const briefing = page.getByRole("dialog", { name: "Briefing", exact: true });
  await briefing.getByText("Review the first Orbit reply", { exact:true }).waitFor();
  await capture(page, "first-briefing");
  await briefing.getByRole("button", { name: "Review decisions" }).click();
  const reviewRow = page.getByTestId("needs-you").getByRole("listitem").filter({ hasText: "Review the first Orbit reply" });
  await reviewRow.waitFor();
  await capture(page, "first-home-review");
  await reviewRow.getByRole("button", { name: "Review", exact: true }).click();
  await page.getByRole("heading", { name: "Review the first Orbit reply", exact: true }).waitFor();
  console.log(`First provider, first reply and conditional Home order passed in ${theme}.`);
}

async function smokeChatStart(page, origin, stageNative) {
  const { repo, checkout, remote } = await addReviewCheckout(page, origin, "New chat here");
  const response = await page.request.post(origin + "/orbit/api/agents", { headers: { origin }, data: { name: "Checkout reviewer", role: "Review release notes" } });
  assert.ok(response.ok(), await response.text());
  if (stageNative) {
    console.log(`Native Chat start fixture: ${JSON.stringify({ data, repo, checkout, ...(chatPublish ? { remote } : {}) })}`);
    return;
  }
  await page.setViewportSize({ width: 960, height: 840 });
  if (theme === "daylight") {
    await composer(page).send("Prepare the layout fixture.");
    await page.getByText("Ready for the layout test.", { exact: true }).waitFor();
    await page.getByRole("status").getByText("Ready", { exact: true }).waitFor();
    await page.getByRole("button", { name: /^Thread actions for / }).click();
    await page.getByRole("menuitem", { name: /Rename/ }).first().waitFor();
    assert.equal(await page.getByRole("menuitem", { name: /^Run agent/i }).count(), 0);
    await page.keyboard.press("Escape");
  }
  assert.equal(await page.getByRole("button", { name: /^Run agent/i }).count(), 0);
  const request = chatRecovery ? "Review this checkout and save a recovery checkpoint."
    : chatPublish ? "Prepare the release notes for publication." : "Review the release notes in this checkout.";
  const title = chatRecovery ? "Recovery fixture release" : chatPublish ? "Publish fixture release notes" : "Chat-started release check";
  await composer(page).send(request);
  await page.getByText(/Started\. Checkout reviewer now works/).first().waitFor();
  await page.goto(origin + "/orbit/work?tab=runs");
  const run = page.getByRole("list", { name: "Agent runs" }).getByRole("listitem").filter({ hasText: title });
  const runLink = await run.getByRole("link", { name: "Open run in Chat" }).getAttribute("href");
  assert.ok(runLink);
  await page.goto(origin + new URL(runLink, origin).pathname);
  if (chatRecovery) {
    await page.getByText("Fixture checkpoint saved.", { exact: true }).waitFor();
    await page.getByRole("button", { name: "Stop generation", exact: true }).click();
    await page.getByRole("button", { name: "Recover run", exact: true }).waitFor();
    await page.reload();
    await page.getByRole("button", { name: "Recover run", exact: true }).click();
    const recovery = page.getByRole("region", { name: "Run recovery" });
    await recovery.getByText("git status --short", { exact: true }).waitFor();
    const resume = recovery.getByRole("button", { name: "Resume run", exact: true });
    await resume.evaluate((button) => { button.click(); button.click(); });
    if (process.platform === "darwin") {
      const verify = recovery.getByRole("button", { name: "Continue after verification", exact: true });
      await verify.waitFor();
      const count = join(checkout, ".recovery-count");
      assert.equal(await readFile(count, "utf8"), "started\n");
      await verify.click();
      const confirm = recovery.getByRole("button", { name: "Confirm continue after verification", exact: true });
      await confirm.evaluate((button) => { button.click(); button.click(); });
      await page.getByText("Review resumed run", { exact: true }).waitFor();
      await page.getByText("Verified checkpoint retained. No actions repeated.", { exact: true }).first().waitFor({ state: "attached" });
      assert.equal(await readFile(count, "utf8"), "started\nwritten-only\n");
      for (const folder of [repo, checkout]) {
        assert.equal(await readFile(join(folder, "release-notes.txt"), "utf8"), "Draft release notes\n");
      }
      console.log("Receipt required, single written continuation confirmed, original files unchanged.");
      return;
    }
    await page.getByText("Review resumed run", { exact: true }).waitFor();
  } else {
    await page.getByRole("button", { name: "Review run", exact: true }).click();
  }
  const review = page.getByRole("dialog", { name: "Task run review" });
  await review.getByText("npm test", { exact: true }).waitFor();
  // The review heading appears on dispatch. Only the resumed provider emits
  // this command, after it has recorded execution in the checkout.
  if (chatRecovery) {
    assert.equal(await readFile(join(checkout, ".recovery-count"), "utf8"), "started\nresumed\n");
  }
  assert.equal(await review.getByLabel("Run checkout").innerText(), await realpath(checkout));
  assert.match(await review.getByLabel("Recorded run diff").innerText(), /\+Reviewed release notes/);
  assert.equal(await readFile(join(repo, "release-notes.txt"), "utf8"), "Draft release notes\n");
  assert.equal(await readFile(join(checkout, "release-notes.txt"), "utf8"), "Reviewed release notes\n");
  await capture(page, "chat-start-review");
  if (chatPublish) assert.equal(await review.getByRole("button", { name: "Commit and push…", exact: true }).count(), 0);
  await review.getByRole("button", { name: "Approve work · Mark done" }).click();
  await review.getByRole("button", { name: "Approve work · Mark done" }).waitFor({ state: "hidden" });
  if (chatPublish) {
    const section = review.getByRole("region", { name: "Publish approved changes" });
    const open = () => section.getByRole("button", { name: "Commit and push…", exact: true }).click();
    const confirm = () => section.getByRole("button", { name: "Confirm commit and push", exact: true }).click();
    const local = (...args) => execFileSync("git", ["-C", checkout, ...args], { encoding: "utf8" });
    const remoteGit = (...args) => execFileSync("git", ["--git-dir", remote, ...args], { encoding: "utf8" });
    const base = local("rev-parse", "HEAD");
    await open();
    await section.getByRole("button", { name: "Confirm commit and push", exact: true }).waitFor();
    assert.match(await section.innerText(), /origin\/orbit-review-fixture/);
    assert.match(await section.getByLabel("Diff to publish").innerText(), /\+Reviewed release notes/);
    assert.match(await section.getByLabel("Diff to publish").innerText(), /\+Release notes reviewed\./);
    assert.match(await section.getByLabel("Publish test results").innerText(), /npm test.*Passed.*Exit 0/s);
    assert.equal(remoteGit("rev-parse", "refs/heads/orbit-review-fixture"), base);
    assert.equal(local("rev-parse", "HEAD"), base);
    await capture(page, "chat-publish-preview");
    const unrelated = join(checkout, "unrelated.txt");
    await writeFile(unrelated, "Private local edit\n");
    await confirm();
    await section.getByText(/outside the approved diff/).waitFor();
    assert.equal(local("rev-parse", "HEAD"), base);
    await rm(unrelated);

    const hook = join(remote, "hooks", "pre-receive");
    await writeFile(hook, "#!/bin/sh\nexit 1\n", { mode: 0o755 });
    await open();
    await confirm();
    await section.getByText(/commit is saved locally/).waitFor();
    const committed = local("rev-parse", "HEAD");
    assert.notEqual(committed, base);
    assert.equal(remoteGit("rev-parse", "refs/heads/orbit-review-fixture"), base);
    await rm(hook);
    await section.getByRole("button", { name: "Review and retry push" }).click();
    await section.getByRole("button", { name: "Confirm push", exact: true }).click();
    await section.getByText(/Pushed .* to origin/).waitFor();
    assert.equal(local("rev-parse", "HEAD"), committed, "Retry uses the existing commit");
    assert.equal(remoteGit("rev-parse", "refs/heads/orbit-review-fixture"), committed);
    assert.equal(remoteGit("rev-parse", "refs/heads/main"), base);
    assert.equal(remoteGit("show", "refs/heads/orbit-review-fixture:release-notes.txt"), "Reviewed release notes\n");
    assert.equal(remoteGit("show", "refs/heads/orbit-review-fixture:review-summary.txt"), "Release notes reviewed.\n");
    assert.equal(local("status", "--porcelain"), "");
    console.log(`Published approved changes on the same checkout in ${theme}; unrelated edits were rejected and push retry reused the commit.`);
  }
  if (verifyRunHistory) {
    const originalChat = new URL(page.url()).pathname;
    await page.goto(origin + "/orbit/dashboard");
    await page.getByRole("link", { name: "Run history", exact: true }).click();
    await page.waitForURL(/tab=runs/);
    const rows = page.getByRole("list", { name: "Agent runs" }).getByRole("listitem");
    const current = rows.filter({ hasText: title }).filter({ hasText: chatRecovery ? "Resumed attempt" : "Pushed" });
    await current.getByText("Completed", { exact: true }).waitFor();
    assert.match(await current.getByLabel("Run checkout").innerText(), /review-checkout.*orbit-review-fixture/s);
    const currentLink = await current.getByRole("link", { name: "Open run in Chat" }).getAttribute("href");
    assert.equal(new URL(currentLink, origin).pathname, originalChat);
    await capture(page, "shared-run-history");
    if (chatRecovery) {
      const earlier = rows.filter({ hasText: title }).filter({ hasText: "Interrupted" });
      await earlier.getByText("Interrupted", { exact: true }).waitFor();
      const priorLink = await earlier.getByRole("link", { name: "Open run in Chat" }).getAttribute("href");
      assert.notEqual(new URL(priorLink, origin).searchParams.get("run"), new URL(currentLink, origin).searchParams.get("run"));
      await earlier.getByRole("link", { name: "Open run in Chat" }).click();
      const source = page.getByRole("dialog", { name: "Task run review" });
      await source.getByRole("heading", { name: "Source run" }).waitFor();
      await source.getByText("Last completed step · git status --short", { exact: true }).waitFor();
      assert.equal(await source.getByRole("button", { name: "Commit and push…" }).count(), 0);
    }
    await page.goto(origin + "/orbit/fleet");
    const node = page.getByRole("list", { name: "Machine nodes" }).getByRole("button").first();
    await node.click();
    await page.getByRole("link", { name: "Run history", exact: true }).click();
    const machine = page.getByLabel("Machine", { exact: true });
    await page.waitForURL(/machine=/);
    assert.equal(await machine.inputValue(), new URL(page.url()).searchParams.get("machine"));
    await current.getByRole("link", { name: "Open run in Chat" }).click();
    await page.getByRole("dialog", { name: "Task run review" }).getByText("npm test", { exact: true }).waitFor();
    assert.equal(new URL(page.url()).pathname, originalChat);
    assert.equal(new URL(page.url()).searchParams.get("run"), new URL(currentLink, origin).searchParams.get("run"));
    await page.goto(origin + "/orbit/work?tab=runs&machine=unavailable-fixture");
    await page.getByText(/The selected machine is unavailable/).waitFor();
    assert.equal(await page.getByRole("list", { name: "Agent runs" }).count(), 0);
    console.log(`Home and machine-filtered Fleet opened the same ${chatRecovery ? "resumed" : "published"} attempt from Run history in ${theme}.`);
  }
  console.log(`${chatRecovery ? "Interrupted run resumed once" : "Agent launched from Chat"} and review stayed on the selected checkout in ${theme}.`);
}

async function smokeChatWatch(page, origin, stageNative) {
  const { url, branch, remote, commit } = JSON.parse(process.env.ORBIT_FIXTURE_WATCH_TARGET ?? "{}");
  assert.ok(branch && remote, "Set ORBIT_FIXTURE_WATCH_TARGET with a branch and remote.");
  const { repo, checkout } = await addReviewCheckout(page, origin, "New chat here", { branch, remote });
  await composer(page).send("Prepare the layout fixture.");
  await page.getByText("Ready for the layout test.", { exact: true }).waitFor();
  const original = page.url();
  if (stageNative) {
    console.log(`Native Chat watch fixture: ${JSON.stringify({ data, repo, checkout, branch, url, commit, threadPath: new URL(original).pathname })}`);
    return;
  }

  await page.setViewportSize({ width: 960, height: 840 });
  const details = page.getByRole("button", { name: "Toggle thread details panel" });
  if (await details.getAttribute("aria-pressed") !== "true") await details.click();
  await page.getByText("Project history", { exact: true }).click();
  await page.getByText("Seed review checkout", { exact: true }).first().waitFor();
  assert.equal(await page.getByRole("button", { name: "Watch CI or pull request" }).count(), 0);
  assert.equal(page.url(), original);
  await capture(page, "chat-project-history");
  console.log(`Chat project history verified in ${theme}.`);
}

const stageChatWatch = process.argv.includes("--stage-native-chat-watch");
const chatWatch = stageChatWatch || process.argv.includes("--chat-watch");
const progress = process.argv.includes("--progress");
const layout = process.argv.includes("--layout");
const stageChatStart = process.argv.includes("--stage-native-chat-start") || process.argv.includes("--stage-native-chat-publish");
const chatPublish = process.argv.includes("--chat-publish") || process.argv.includes("--stage-native-chat-publish");
const chatRecovery = process.argv.includes("--chat-recovery");
const verifyRunHistory = process.argv.includes("--run-history");
const chatStart = stageChatStart || chatRecovery || chatPublish || process.argv.includes("--chat-start");
const knowledge = process.argv.includes("--knowledge");
const skillCleanup = process.argv.includes("--skill-cleanup");
const skillVersions = process.argv.includes("--skill-versions");
const preview = createServer((_, response) => {
  response.setHeader("Content-Type", "text/html; charset=utf-8");
  response.end("<title>Orbit layout fixture</title><h1>Orbit layout fixture</h1>");
});
if (layout) {
  preview.listen(0, "127.0.0.1");
  await once(preview, "listening");
}
const previewUrl = layout ? `http://127.0.0.1:${preview.address().port}` : undefined;
const rigEnv = { ...process.env, ORBIT_TELEMETRY_ENABLED: "false", ORBIT_FIXTURE_PREVIEW_URL: previewUrl ?? "" };
if (process.argv.includes("--shell")) {
  for (const key of Object.keys(rigEnv)) {
    if (key.startsWith("ORBIT_OTLP_") || key.startsWith("OTEL_EXPORTER_OTLP_")) delete rigEnv[key];
  }
  if (metricsUrl) rigEnv.ORBIT_OTLP_METRICS_URL = metricsUrl;
}
// Exercise owner approval without granting the provider permission to create agents.
if (!(progress || automationDelivery || firstChat || chatWatch || chatStart || layout || knowledge || skillCleanup || skillVersions || process.argv.includes("--shell") || process.argv.includes("--worker-restart"))) {
  rigEnv.ORBIT_FIXTURE_TEAM = "1";
}
const restart = process.argv.includes("--worker-restart");
let browser, page, rig, done, origin;
async function launchRig() {
  origin = undefined;
rig = spawn("cargo", [
  "run", "--locked", "--manifest-path", "core/Cargo.toml", "-p", "orbit-proxy",
  "--example", "fixture_rig", "--", data, join(root, "sidecar"), process.execPath,
], {
  cwd: root,
  stdio: ["ignore", "pipe", "inherit"],
  env: rigEnv,
});
done = once(rig, "exit");
const entries = createInterface({ input: rig.stdout });
const address = Promise.withResolvers();

entries.on("line", (line) => {
  if (line.startsWith("URL ")) origin = line.slice(4).trim();
  if (line.startsWith("ENTER ")) address.resolve(line.slice(6).trim());
});
const startup = setTimeout(() => address.reject(new Error("Fixture startup timed out.")), 90_000);

try {
  const enter = await Promise.race([
    address.promise,
    done.then(() => { throw new Error("Fixture exited before it was ready."); }),
  ]);

  assert.equal(new URL(origin).hostname, "127.0.0.1");
  assert.equal(new URL(enter).origin, new URL(origin).origin);
  return enter;
  } finally {
    clearTimeout(startup);
  }
}
async function onboard(enter) {
  await page.goto(enter);
  await page.waitForLoadState("networkidle", { timeout: 10_000 }).catch(() => {});
  if (progress) await page.getByRole("button", { name: "Get started", exact: true }).click();
  const startButton = page.getByRole("button", { name: "Start", exact: true });
  const importAndStart = page.getByRole("button", { name: /^Import .+ and start$/i });
  const continueToChat = page.getByRole("button", { name: "Continue to Chat", exact: true });
  await startButton.or(importAndStart).or(continueToChat).waitFor();
  const importProjects = page.getByRole("checkbox", { name: /import .*projects and their threads/i });
  if (await importProjects.isVisible() && await importProjects.isChecked()) await importProjects.click();
  await startButton.or(continueToChat).click();

}
async function stopRig() {
  rig.kill("SIGINT");
  await done.catch(() => {});
}
async function verifyRestart() {
  // No browser storage, long-lived socket or server registry survives a restart.
  for (let pass = 0; pass < 3; pass++) {
    if (pass) {
      await page.context().close();
      await stopRig();
      const enter = await launchRig();
      page = await browser.newPage();
      page.setDefaultTimeout(18_000);
      await page.addInitScript(id => localStorage.setItem("orbit:theme", id), "orbit-" + theme);
      await page.goto(enter);
      await page.getByText("Start a chat", {exact:true}).waitFor();
    }
    await page.goto(origin + "/orbit/fleet#internal-workers");
    const region = page.getByRole("region", {name:"Internal workers"});
    const paused = pass === 1;
    await region.getByText(new RegExp("workers · " + (paused ? 2 : 0) + " paused")).waitFor();
    for (const name of [/goal assignments/i, /plugin tool calls/i]) {
      const row = region.getByRole("button", {name});
      for (let i=0; i<12 && !(await row.count()); i++) {
        await region.getByRole("button",{name:"Next",exact:true}).click();
      }
      await row.click();
      const button = action => region.getByRole("button",{name:action+" worker",exact:true});
      await button(paused ? "Resume" : "Pause").waitFor();
      if (paused) {
        await region.getByRole("button",{name:"History",exact:true}).click();
        await region.getByText("restored",{exact:true}).waitFor();
        await capture(page, name.source.startsWith("goal") ? "restored-goal" : "restored-plugin");
      }
      if (pass < 2) {
        await button(paused ? "Resume" : "Pause").click();
        await button(paused ? "Pause" : "Resume").waitFor();
      }
    }
  }
  console.log("Pauses and resumes for scheduled work and MCP app calls survived two server restarts.");
  // Only execute our own disposable stdio fixture. It never connects to a network.
  const fixture = join(data,"waiting-server.mjs");
  await writeFile(fixture, "process.stdin.resume();");
  const url = origin + "/orbit/api/plugins";
  const created = await page.request.post(url,{headers:{origin},data:{kind:"mcp",name:"Local test fixture",source:JSON.stringify(process.execPath)+" "+JSON.stringify(fixture)}});
  assert.equal(created.status(),201);
  const {id} = await created.json();
  const configured = await page.request.patch(url+"/"+id,{headers:{origin},data:{enabled:true,trusted:true}});
  assert.ok(configured.ok());
  await page.goto(origin+"/orbit/library?tab=plugins");
  await page.getByRole("button",{name:"Test connection",exact:true}).first().click();
  await page.getByText(/Waiting for the server handshake/).waitFor();
  await capture(page,"plugin-handshake");
  await page.getByRole("button",{name:"Stop plugin test",exact:true}).click();
  await page.getByText(/Stop requested/).waitFor();
  assert.equal((await (await page.request.get(url+"/"+id)).json()).status,"untested");
  assert.equal((await (await page.request.get(url+"/status")).json()).probe,undefined);
  console.log("Stopped a live disposable plugin handshake and preserved its prior result.");
}
try {
  const enter = await launchRig();
  browser = await chromium.launch();
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 },
    reducedMotion: process.argv.includes("--reduced-motion") ? "reduce" : "no-preference" });
  page = await context.newPage();
  const retryAttempts = progress || restart || firstChat || layout || knowledge || skillCleanup || skillVersions || chatStart || process.argv.includes("--shell") ? [] : await interceptRoomRetries(page);
  page.setDefaultTimeout(18_000);
  await context.addInitScript((id) => localStorage.setItem("orbit:theme", id), "orbit-" + theme);
  if (progress) await page.addInitScript(() => Object.defineProperty(window, "__TAURI_INTERNALS__", { value: undefined }));
  await onboard(enter);
  if (restart) await verifyRestart();
  else if (automationDelivery) await smokeAutomationDelivery(page, origin);
  else if (firstChat) await smokeFirstChat(page, origin);
  else if (chatWatch) await smokeChatWatch(page, origin, stageChatWatch);
  else if (chatStart) await smokeChatStart(page, origin, stageChatStart);
  else if (progress) await smokeProgress(page, origin);
  else if (layout) await smokeLayout(page, origin);
  else if (knowledge) await smokeKnowledge(page, origin);
  else if (skillCleanup) await smokeSkillCleanup(page, origin);
  else if (skillVersions) await smokeSkillVersions(page, origin);
  else if (process.argv.includes("--shell")) await smokeShell(page, origin);
  else {
    await smokeGoal(page, origin, retryAttempts);
    if (process.argv.includes("--appearance")) await smokeAppearance(page, origin);
  }
} catch (error) {
  await page?.screenshot({ path: join(data, "failure.png") }).catch(() => {});
  console.error("Fixture artifacts:", data);
  throw error;
} finally {
  await browser?.close();
  await stopRig();
  if (metricsSink) await new Promise((resolve) => metricsSink.close(resolve));
  if (layout) await new Promise((resolve) => preview.close(resolve));
}
