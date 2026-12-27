import {scanMac,stopScan} from "../../components/onboarding/macDiscovery";
import {macDesktop} from "../../lib/macDefaults";
import {activeDialog} from "./voiceDialog";
import { closeActivity, activityState, openActivity } from "../overview/activity";
import { describeTrace, clearTrace, exportTrace, type Route } from "./actionTrace";
import { cancelPendingConfirmation } from "./confirmation";
import { getVoiceRuntime } from "./voiceRuntime";
import { observeChanges } from "./screenChanges";
import { localNavigation } from "./localNavigation";
import { readPullRequestListPreferences } from "../../components/pullRequest/pullRequestListPreferences";
import { describeCommandHistory, clearCommandHistory } from "./commandHistory";
import { shortcutSpeech } from "./shortcutActions";
import { visibleStatus } from "./visibleStatus";
import { setAmbient, setCompact } from "../prefs/readingMode";
import { levels, setNarration, setQuietHours } from "./narration";
import { useNavigate, useRouter } from "@tanstack/react-router";
import { useNavigateToMainApp } from "../../components/sidebar/mainAppLocation";
import { ORBIT_PAGES } from "../orbitPages";
import {
  destinations,
  replayActive,
  currentVoiceAction,
  destinationFor,
  normalizeSpeech,
} from "./voiceActions";

import { useAvailableSettingsSearchItems } from "../../components/settings/useAvailableSettingsSearchItems";
import { guidanceQuery, settingsMatches } from "./settingsGuide";
import { describeRequests, clearRequests } from "../api/requestActivity";
import { spokenSettings } from "./voiceActions";

// Only navigation and draft previews can outlive the command inspector.
export const studioNavigation = (text: string) =>
  /^(improve (?:the )?memory orb|open studio|customize home|simplify home|what would you improve[?]?|undo my last layout change|build a widget .+)$/.test(
    normalizeSpeech(text),
  );

export function useOrbitCommands() {
  const navigate = useNavigate();
  const router = useRouter();
  const openChat = useNavigateToMainApp();
  const availableSettings = useAvailableSettingsSearchItems();
  return async (
    text: string,
    signal: AbortSignal,
    mark?: (route: Route) => void,
  ): Promise<string | null> => {
    if (signal.aborted) return "";
    if(macDesktop && /^(?:what is orbit doing|what is running on this mac|what.s orbit doing)$/.test(normalizeSpeech(text)))text="read processes";
    const command = normalizeSpeech(text);
    if(macDesktop&&command==="stop reading"){getVoiceRuntime()?.stopNarration();return "Reading stopped."}
    if(macDesktop&&command==="what can i do here"){
      if(activeDialog())return currentVoiceAction("read controls")?.()??"Say read dialog.";
      const focused=currentVoiceAction("read focused process")??currentVoiceAction("read worker controls");
      return (activityState()&&focused?focused():currentVoiceAction("read controls")?.())??"Say voice help to hear available actions.";
    }
    if (
      ["stop speaking", "stop speaking here", "stop listening", "stop narration"].includes(command)
    ) {
      getVoiceRuntime()?.stopNarration();
      return "";
    }
    if(macDesktop&&!activeDialog()&&!replayActive()){
      if(["show skill review","what did we learn","read telegram deliveries"].includes(command)){
        const telegram=command==="read telegram deliveries";
        closeActivity();
        if(!currentVoiceAction(command)){
          if(telegram)await navigate({to:"/settings/connections",search:{tab:"channels"}});
          else await navigate({to:"/orbit/library",search:{tab:"skills",skillView:"mine"}});
        }
        for(let frame=0;frame<40&&!signal.aborted&&!activeDialog()&&!replayActive();frame++){
          const action=currentVoiceAction(command);
          if(action)return action();
          await new Promise(resolve=>setTimeout(resolve,50));
        }
        return telegram?"Check Telegram in Channels and access.":"Check My skills in Library.";
      }
      if(command==="show model assignments"||command==="read model receipts"){
        if(!currentVoiceAction(command))await navigate({to:"/settings/providers"});
        for(let frame=0;frame<40&&!signal.aborted&&!activeDialog();frame++){
          const action=currentVoiceAction(command);
          if(action)return action();
          await new Promise(resolve=>setTimeout(resolve,25));
        }
        return signal.aborted?"":"Choose this Mac in Models, then ask again.";
      }
      if(["stop scanning","stop scan"].includes(command))return stopScan();
      if(["find my providers","find my ai providers","check this mac","open setup and health","repair voice","explain decision models"].includes(command)){
       if(command==="repair voice"){await navigate({to:"/settings/voice"});return "Check the selected voice model and microphone."}
       if(command==="explain decision models")return "Decision models help choose next steps. They are optional and separate from the chat model.";
       if(!currentVoiceAction("check this mac"))await navigate({to:"/settings/about"});
       return scanMac();
      }
    }
    if (command === "halt computer control" && !replayActive()) {
      return (
        (await currentVoiceAction(command)?.()) ??
        "No active session here. Use Control Option Escape on the Mac."
      );
    }
    if (replayActive()) {
      mark?.("Replay");
      const action = currentVoiceAction(text);
      return action ? action() : "Replay is read only. Say return to live to control the team.";
    }
    if (
      [
        "show live activity",
        "open live activity",
        "open fleet",
        "show fleet",
        "open activity",
        "show activity",
        "what is running",
        "what's running",
      ].includes(command)
    ) {
      const running = command.endsWith("running");
      openActivity(running ? "processes" : "");
      return running
        ? "Activity. Say read processes."
        : "Activity. Say read live activity, show processes or show activity history.";
    }
    if (["show waiting chats", "open waiting chats"].includes(command) && !currentVoiceAction(text)) {
      openActivity("waiting-chats");
      return "Opening waiting chats in Activity.";
    }
    if (["show activity history", "open activity history"].includes(command)) {
      openActivity("history");
      return "Activity history. Say show shared history or show service requests.";
    }
    if (["wait", "cancel that", "wrong target", "i meant another project"].includes(command)) {
      cancelPendingConfirmation();
      return "Pending voice approval cleared. Running work continues. Select the intended target.";
    }
    if (["read action timings", "why was that slow"].includes(command)) return describeTrace();
    if (command === "export action timings") return exportTrace();
    if (command === "clear action timings") return clearTrace();
    if (["what changed here", "compare screen status"].includes(command)) return observeChanges();
    const scroll = localNavigation(command);
    if (scroll) return scroll;
    if (
      /^(?:(?:do not|don't|never) )?(?:pause|resume|stop|cancel|approve|confirm|send|delete|reject|enable|disable|remove|revoke)\b/.test(
        command,
      ) &&
      /\b(?:then|and|instead|except)\b/.test(command)
    ) {
      mark?.("Clarify");
      return "Give one control request at a time. No change made.";
    }
    if (
      /^(?:do not|don't|never) (?:pause|resume|stop|cancel|approve|confirm|send|delete|reject|enable|disable|remove|revoke)\b/.test(
        command,
      )
    ) {
      mark?.("Clarify");
      cancelPendingConfirmation();
      return "No action taken. Pending voice approval cleared.";
    }
    if (
      [
        "show shared history","read shared history","refresh shared history","show worker handoff",
        "show worker recovery",
        "read worker recovery",
        "show shared controls",
        "read shared controls",
        "read last worker change",
        "read control attempts",
        "refresh worker recovery",
      ].includes(command) || command.startsWith("find worker code ")
    ) {
      if (command.endsWith("shared history")) openActivity("history");
      else if (!currentVoiceAction(command)) openActivity("internal-workers");
      for (let i = 0; i < 25 && !signal.aborted && !!activityState(); i++) {
        const show = currentVoiceAction(command);
        if (show) return show();
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
      return "Choose a connected machine with diagnostics access in Activity.";
    }
    if (
      ["show machine resources", "open system usage", "show system resources"].includes(command)
    ) {
      const machine = activityState()?.machine;
      await navigate({ to: "/usage", search: { tab: "system", ...(machine ? { machine } : {}) } });
      return "System resources.";
    }
    if (command === "show connected devices") {
      await navigate({ to: "/settings/connections", search: { tab: "access" } });
      return "Channels and access.";
    }
    if (command === "read service requests" || command === "read request history")
      return describeRequests();
    if (command === "read last request") return describeRequests(true);
    if (command === "clear request history") return clearRequests();
    if (command === "show service requests" || command === "show request history") {
      if (!currentVoiceAction(command)) openActivity("history");
      for (let i = 0; i < 25 && !signal.aborted && !!activityState(); i++) {
        const show = currentVoiceAction(command);
        if (show) return show();
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
      return "Open Activity to see service requests.";
    }
    const advanced = command.match(/^(?:open|show|expand) advanced (general|appearance|voice|keyboard|models?|agents?|projects?|connections?|privacy|about) settings$/);
    if (advanced) {
      const categories = {
        general:"general", appearance:"appearance",voice:"voice",keyboard:"keybindings",model:"providers",models:"providers",
        agent:"browser",agents:"browser",project:"projects",projects:"projects",connection:"connections",connections:"connections",privacy:"maintenance",about:"about",
      } as const;
      const category=categories[advanced[1] as keyof typeof categories];
      await navigate({to:`/settings/${category}`,search:{tab:"advanced"}});
      const expand=currentVoiceAction("expand advanced");
      if(expand) return expand();
      return "Opened settings. Say expand advanced.";
    }
    const aliases:Record<string,string>={
      "show browser profiles":"browser profiles","show text generation model":"text generation model",
      "show default agent":"default agent","show default project folder":"default project folder","show new chat project":"new chat project",
      "show my phone":"connect iphone","show iphone pairing":"connect iphone","show quiet hours":"quiet hours",
      "show api keys":"api keys","open api keys":"api keys","show model defaults":"defaults and helpers",
      "show defaults and helpers":"defaults and helpers","show environments":"environments",
      "show connected environments":"environments","change my default model":"default model",
      "show default model":"default model","open diagnostics":"diagnostics","show diagnostics":"diagnostics",
      "show computer access":"computer","show network access":"network access",
    };
    const query = Object.hasOwn(aliases,command)?aliases[command]:guidanceQuery(command);
    if (query && !currentVoiceAction(text)) {
      const matches = settingsMatches(query, availableSettings);
      if (matches.length > 1) {
        mark?.("Clarify");
        return (
          "Which setting? Say guide me to, followed by " +
          matches
            .slice(0, 4)
            .map((m) => m.title)
            .join(", or ") +
          "."
        );
      }
      const item = matches[0];
      if (item) {
        mark?.("Screen");
        const hash = item.targetId ?? item.id;
        const name = spokenSettings[item.to] + ". " + item.title;
        await navigate({
          to: item.to,
          search: (previous) => ({ ...previous, tab: item.tab }),
          hash,
          state: { settingsTargetHighlight: true },
        });
        for (let i = 0; i < 24 && !signal.aborted; i++) {
          if (
            document.hidden ||
            router.state.location.pathname !== item.to ||
            (router.state.location.hash && router.state.location.hash !== hash)
          )
            return "Guide closed.";
          const row = document.getElementById(hash);
          if (row?.getClientRects().length) {
            const { scrollToSettingsTarget } =
              await loadSettingsLayout();
            if (
              signal.aborted ||
              !row.isConnected ||
              document.hidden ||
              (router.state.location.hash && router.state.location.hash !== hash)
            )
              return "Guide closed.";
            scrollToSettingsTarget(hash);
            return name + ". Highlighted the section. No setting changed.";
          }
          await new Promise((resolve) => setTimeout(resolve, 100));
        }
        return name + ". The control isn't visible in this view.";
      }
      if (Object.hasOwn(aliases, command) || command.startsWith("guide me to "))
        return "No matching setting. Try the name shown in Settings.";
    }
    if (command === "read shortcut history" || command === "recent shortcuts")
      return describeCommandHistory();
    if (command === "clear shortcut history") {
      clearCommandHistory();
      return "Shortcut history cleared.";
    }
    if (command === "use compact layout" || command === "use comfortable layout") {
      setCompact(command === "use compact layout");
      return command === "use compact layout" ? "Compact layout" : "Comfortable layout";
    }
    if (command === "use focus mode" || command === "use ambient mode") {
      if (macDesktop) return "Ambient background is always on for Mac.";
      setAmbient(command === "use ambient mode");
      return command === "use ambient mode" ? "Ambient mode" : "Focus mode";
    }
    if (command === "enable quiet hours" || command === "disable quiet hours") {
      setQuietHours(command === "enable quiet hours");
      return command === "enable quiet hours"
        ? "Quiet hours from ten PM to eight AM."
        : "Quiet hours off.";
    }
    if (command === "tell me only when you need me") {
      setNarration("Essential");
      return "Essential updates for decisions, failures and completion.";
    }
    const level = levels.find((option) => command === "set narration to " + option.toLowerCase());
    if (level) {
      setNarration(level);
      return "Team narration set to " + level;
    }

    if (command === "stop") return "Speech stopped. Which assignment do you want to stop?";
    if (studioNavigation(command)) {
      closeActivity();
      if (router.state.location.pathname !== "/orbit/dashboard")
        await navigate({ to: "/orbit/dashboard" });
      for (let i = 0; i < 30 && !signal.aborted; i++) {
        if (
          document.hidden ||
          activityState() ||
          router.state.location.pathname !== "/orbit/dashboard"
        )
          return "Studio canceled.";
        const action = currentVoiceAction(text);
        if (action) return action();
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
      return "Home is unavailable. No change made.";
    }
    const local = currentVoiceAction(text);
    if(macDesktop && !local && !activeDialog() && !replayActive()){
      const timeline=/^(?:read plugin (?:jobs|requests|restrictions)|read tool activity|(?:pause|resume) new plugin calls|select plugin (?:job|restriction|request) \S+)$/.test(command);
      const discover=/^(?:discover (?:plugins|integrations)|scan for plugins|read integrations|review connector .+|search integrations .+)$/.test(command);
      const installed=/^(?:read plugins|installed plugins|select plugin (?!request|job|restriction|process).+)$/.test(command);
      if(timeline || discover || installed){
        if(timeline) openActivity("plugin-activity");
        else await navigate({to:"/orbit/library",search:{tab:"plugins"}});
        const tab=discover?"discover integrations":"installed plugins";
        let opened=timeline;
        for(let i=0;i<35 && !signal.aborted && !activeDialog() && !replayActive();i++){
          const action=currentVoiceAction(text);
          if(action)return action();
          if(!opened){
            const show=currentVoiceAction(tab);
            if(show){await show();opened=true;}
          }
          await new Promise(resolve=>setTimeout(resolve,100));
        }
        return "Plugin controls unavailable. Check the connected Mac and its permissions.";
      }
    }
    if (command === "read window changes" && !local)
      return "No active window comparison. Open Commands and timing in Activity.";
    if (!local && /^(?:read|clear|show|close) process changes$/.test(command))
      return "Open the process finder first.";
    if (local) {
      mark?.(/\b(it|its|this|that|one doing)\b/.test(command) ? "Context" : "Screen");
      return local();
    }
    if (
      /^(?:open worker change|read remote jobs|select remote job|read plugin progress|close worker recovery|why can(?:not|.t) i pause it)\b/.test(
        command,
      )
    ) {
      mark?.("Clarify");
      return "Open Activity and select a connected worker first. Say show worker recovery or show remote jobs.";
    }

    if (
      /^(?:(?:pause|stop|resume) (?:it|focused process)|what is (?:it|the (?:first|second|third|fourth|fifth|sixth) one) doing|who owns it|open its controls|show its history|read focused process|close process details|halt computer control)$/.test(
        command,
      )
    )
      return "No matching target here. Say show processes or select a worker first.";
    if (["read status", "read visible status", "what is the status"].includes(command))
      return visibleStatus();
    if (["what is this", "where am i", "describe this screen"].includes(command)) {
      const path = router.state.location.pathname;
      const page = ORBIT_PAGES.find((item) => item.path === path);
      const title = page
        ? page.label + ". " + page.description
        : (destinations.find((item) => item.path === path)?.label ?? "Orbit");
      return title + ". " + currentVoiceAction("voice help")?.();
    }
    if (shortcutSpeech["usage.open"].includes(command)) {
      await navigate({ to: "/usage" });
      return "Usage";
    }
    if (shortcutSpeech["navigation.forward"].includes(command)) {
      router.history.forward();
      return "Forward navigation requested.";
    }
    if (["connect iphone", "open iphone settings", "show iphone access"].includes(command)) {
      if (location.hostname !== "127.0.0.1") return "Open iPhone access on your Mac.";
      await navigate({ to: "/settings/connections", search: { tab: "access" } });
      return "Sharing and access. Say read iPhone status.";
    }
    if (
      /^(?:read iphone status|read phone connection|refresh iphone status|reconnect iphone|create iphone pairing code|disconnect iphone)$/.test(
        command,
      )
    )
      return "Open iPhone settings on the Mac first.";
    if (/^(?:use process code |filter processes |find process |search processes |(?:show|read) process coverage$|show process handoff$|read processes$|read process list$)/.test(command)) {
      const fleet = !!activityState();
      if (fleet) {
        const open = currentVoiceAction("show processes");
        if (open) await open();
        else openActivity("processes");
      } else {
        const open = currentVoiceAction("open process finder");
        if (open) await open();
        else openActivity("processes");
      }
      const target = router.state.location.href;
      for (let i = 0; i < 30 && !signal.aborted; i++) {
        if ((router.state.location.href !== target && router.state.location.pathname !== "/orbit/fleet") || !activityState())
          return "Process finder closed.";
        const find = currentVoiceAction(text);
        if (find) return find();
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
      return "Choose a connected machine with diagnostics access.";
    }
    if (
      [
        "show action timings",
        "show window observation",
        "open command inspector",
        "observe a window",
      ].includes(command)
    ) {
      openActivity("history");
      for (let i = 0; i < 25 && !signal.aborted; i++) {
        if (!activityState()) return "Activity closed.";
        const open = currentVoiceAction("open command inspector");
        if (open) {
          await open();
          return command.includes("window")
            ? "Choose Observe a window in Commands and timing if available. Window selection requires your permission."
            : "Activity. Commands and timing.";
        }
        await new Promise((resolve) => setTimeout(resolve, 80));
      }
      return "Open Activity to inspect commands.";
    }
    if (["show processes", "open process finder", "show all processes"].includes(command)) {
      openActivity("processes");
      return "Activity. Select a connected machine with diagnostics access, then say read processes.";
    }
    if (
      /^(?:find process|search processes|inspect process|open process|read process|close process finder|next process page|previous process page|export fleet timeline)\b/.test(
        command,
      )
    )
      return "Say show processes on a connected machine first.";
    if (["show provider controls", "show provider jobs"].includes(command)) {
      openActivity("provider-controls");
      return "Activity. Say read remote jobs, then select remote job and its number.";
    }
    if (["show plugin activity", "show plugin operations", "show remote jobs"].includes(command)) {
      openActivity("plugin-activity");
      return "Activity. Say read plugin activity.";
    }
    if (
      [
        "show shared scheduling","show fleet scheduling",
        "show workers",
        "open workers",
        "show internal workers",
        "open internal workers",
      ].includes(command)
    ) {
      openActivity("internal-workers");
      return "Activity. Say read workers, then select worker and its number.";
    }
    if (["open plugins", "show plugins", "manage plugins", "show mcp servers"].includes(command)) {
      await navigate({ to: "/orbit/library", search: { tab: "plugins" } });
      return "Plugins. Say read plugins or select plugin followed by a number.";
    }
    if (
      [
        "open background activity",
        "show background jobs",
        "show background work",
        "show background processes",
        "show background activity",
      ].includes(command)
    ) {
      openActivity("");
      return "Activity. Say read background activity or open diagnostics.";
    }
    if (
      ["open schedules", "show schedules", "open workflows", "show workflows"].includes(command)
    ) {
      const tab = command.endsWith("schedules") ? "schedules" : "workflows";
      await navigate({ to: "/orbit/automations", search: { tab } });
      return tab === "schedules" ? "Schedules" : "Workflows";
    }
    if (
      [
        "show automation calendar",
        "open calendar",
        "what runs tomorrow",
        "read upcoming runs",
        "show weekly calendar",
      ].includes(command)
    ) {
      await navigate({ to: "/orbit/automations", search: { tab: "schedules" } });
      let requestedCalendar = false;
      for (let i = 0; i < 40 && !signal.aborted; i++) {
        if (router.state.location.pathname !== "/orbit/automations") return "Calendar closed.";
        const read = currentVoiceAction(command);
        if (read) return read();
        // On phones the list opens first. Mount the agenda before asking it to read.
        const open = currentVoiceAction("open calendar");
        if (open && !requestedCalendar) {
          requestedCalendar = true;
          await open();
        }
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
      return "Calendar unavailable.";
    }
    if (["open source control", "show source control", "show pull requests"].includes(command)) {
      await navigate({ to: "/pull-requests", search: readPullRequestListPreferences() });
      return "Source control";
    }
    const destination = destinationFor(command);
    if (destination) {
      await navigate({ to: destination.path });
      return destination.label;
    }
    if (["open chat", "show chat", "back to chat", "open chats"].includes(command)) {
      await openChat();
      return "Chat";
    }
    if (shortcutSpeech["navigation.back"].includes(command)) {
      if (!router.history.canGoBack()) return "You're at the first screen.";
      router.history.back();
      return "Previous screen";
    }
    if (
      [
        "show approvals",
        "show my approvals",
        "what needs me",
        "read my briefing",
        "give me a briefing",
        "show briefing",
        "plan my day",
        "show today's plan",
        "show my day",
        "open your day",
      ].includes(command)
    ) {
      await navigate({ to: "/orbit/dashboard" });
      // Home registers its live, permission-filtered briefing after the queries settle.
      for (let attempt = 0; attempt < 60 && !signal.aborted; attempt++) {
        if (router.state.location.pathname !== "/orbit/dashboard") return "Briefing canceled.";
        const briefing = currentVoiceAction(command);
        if (briefing) return briefing();
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
      return "Home is still loading. Ask for your briefing again.";
    }
    if (
      [
        "open inbox",
        "show inbox",
        "open board",
        "show board",
        "show run history",
        "open run history",
      ].includes(command)
    ) {
      if (macDesktop && command.endsWith("board")) {
        return (await currentVoiceAction("show team board")?.()) ?? "Open a chat to see its team board.";
      }
      const tab = command.endsWith("inbox")
        ? "inbox"
        : command.endsWith("board")
          ? "board"
          : "runs";
      await navigate({ to: "/orbit/work", search: { tab } });
      return tab === "runs" ? "Run history" : tab;
    }
    if (shortcutSpeech["composer.dictation"].some((prefix) => command.startsWith(prefix + " ")))
      return "Select a text-only draft before dictating.";
    if (
      /^(?:control page|read field|read form errors|read validation errors|set field to|pick option|clear field|confirm control|cancel control)\b/.test(
        command,
      )
    )
      return "Select the control on this screen first.";
    const candidate = command.replace(/^(?:do not|don't|never) /, "");
    if (
      Object.values(shortcutSpeech).some((phrases) =>
        phrases.some((phrase) => candidate === phrase || candidate.startsWith(phrase + " and ")),
      ) ||
      /^(?:go to|select) (?:chat|model) (?:too|to|for|ten|\d+)$/.test(candidate) ||
      /^(?:(?:select|read|pause|resume|stop) remote jobs?|(?:pause|resume|inspect) (?:fleet|shared) scheduling|read coordinators|read walkers?|resume walker|show worker history|hide worker history|follow worker|open followed worker|select worker|read worker|read workers|read internal workers|read paused workers|list workers|refresh workers|(?:next|previous) worker page|(?:pause|resume) (?:selected )?worker|read extension status|read provider extensions|read active runs|open active run|refresh processes|refresh monitor|retry monitor|open process monitor|show machine processes|add plugin|import plugin|revoke plugin|review plugin|show plugin|hide plugin|plugin status|list plugins|read plugins|list processes|process status|toggle child processes|read selected process|interrupt selected process|force quit selected process|(?:next|previous) (?:background|process) page|close background|open background|show background|read background|background status|select plugin|read plugin|stop plugin test|stop plugin process|stop selected plugin process|test plugin|enable plugin|disable plugin|remove plugin|trust plugin|open diagnostics|read processes|select process|interrupt process|force quit process|find shortcut|read shortcuts|clear shortcut search|set spoken name|reset spoken name|give a task|ask in chat|edit agent settings|remind me later|schedule briefing|refresh resources|check local server|set project narration|open agent|select option|choose option|retry this|read reply draft)\b/.test(
        candidate,
      )
    )
      return "That control is unavailable here. Say voice help for available actions.";
    if (
      /^(?:run this workflow|test this automation|edit automation|enable this automation|enable this workflow|request changes|request a revision|draft feedback|send feedback|draft chat message|read chat draft|read it back|change the last sentence|send chat draft|clear chat draft|keep draft|what changed|show details|read the result|confirm team message|send team message|draft team reply|cancel team message|read team draft|open decision|show assignment|show team activity|show steps|expand this step|review run|show me the evidence)\b/.test(
        command,
      )
    ) {
      return "That control is unavailable here. Say voice help for available actions.";
    }
    if (
      /^(?:(?:find|focus|choose|hide|show|read|next|previous) (?:dialog|control|setting)|(?:open|search|clear) setting|(?:dismiss|close) dialog|(?:save|review|run this|run selected) schedule|start schedule|read schedule|schedule for|review schedule|read plugin controls|stage file text|apply file edit|discard file edit|set chat width|show effort as|draft task note|save task note|plugin name|use local command|use web address|save plugin|retry team deliveries|retry failed deliveries|schedule (?:title|prompt|project|for)|open calendar event|(?:enable|disable) (?:glass surfaces|math rendering|composer context)|set (?:glass opacity|contrast))/.test(
        candidate,
      )
    )
      return "That command is unavailable on this screen.";
    if (
      /^(?:open remote chat|open remote assignment|inspect assignment machine|read assignment machine|open originating chat|open assignment source|interrupt selected server child|force quit selected server child|select server child|read server children|read live processes|refresh server children|toggle server descendants|(?:previous|next) server page|read workflow steps|open workflow step|preview layout version|list teammates|mention teammate|open studio|customize home|preview home|apply layout|previous layout|toggle workload|read team dock|read current step|export fleet summary|show machine|show primary graph|pause|resume|cancel|approve|reject|deny|confirm|replay|stop|address|send team|return to live)\b/.test(
        command,
      )
    ) {
      return "I couldn't match that control. Say voice help for available actions.";
    }
    if (
      /^(?:point to|highlight control|hide guidance|what is the .+ one doing|halt computer|read computer|show computer|read action timings|scroll again)\b/.test(
        command,
      )
    ) {
      mark?.("Clarify");
      return "That control is unavailable here. Say voice help.";
    }
    return null;
  };
}

function loadSettingsLayout() {
  return import("../../components/settings/settingsLayout");
}
