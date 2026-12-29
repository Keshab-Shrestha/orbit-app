import { createFileRoute, useLocation, useRouter } from "@tanstack/react-router";
import { openActivity } from "../orbit/overview/activity";
import { ActivityScope, useVoiceActions } from "../orbit/voice/voiceActions";
import { FleetPage } from "../orbit/pages/Fleet";
import { ArrowLeft } from "lucide-react";

export const Route = createFileRoute("/_chat/orbit/fleet")({
  validateSearch: (search: Record<string, unknown>) => ({
    ...(typeof search.machine === "string" && search.machine ? { machine: search.machine } : {}),
  }),
  component: FleetRoute,
});

function FleetRoute() {
  const { machine } = Route.useSearch();
  const navigate = Route.useNavigate();
  const section = useLocation({ select: (l) => l.hash });
  const router = useRouter();
  const back = () => {
    if (router.history.canGoBack()) router.history.back();
    else void navigate({ to: "/orbit/dashboard", replace:true });
    return "Activity closed.";
  };
  useVoiceActions([{phrases:["close activity","hide activity","close fleet"],run:back}]);
  return <main aria-label="Activity" className="min-w-0 flex flex-1 flex-col min-h-0">
    <header className="flex items-center gap-3 px-5 h-12 border-b">
      <button type="button" aria-label="Close activity" onClick={back} className="rounded-md p-1 hover:bg-muted"><ArrowLeft size={16}/></button>
      <h1 className="font-semibold text-base">Activity</h1>
    </header>
    <div className="flex-1 min-h-0 overflow-auto p-4" data-activity-scroll="">
      <div className="mx-auto max-w-[1480px]"><ActivityScope.Provider value={true}>
        <FleetPage selectedId={machine??null} section={section} setSelectedId={id=>openActivity(section.startsWith("task:")?"processes":section,id)}/>
      </ActivityScope.Provider></div>
    </div>
  </main>;
}
