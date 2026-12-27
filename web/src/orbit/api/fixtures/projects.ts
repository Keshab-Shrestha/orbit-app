import type { Project } from "../types";

export const projectFixtures: ReadonlyArray<Project> = [
  {
    id: "proj-1",
    name: "cedar-site",
    path: "~/Developer/cedar-site",
    branch: "main",
    threadCount: 14,
    model: null,
    lastOpenedAt: "2026-11-13T06:40:00Z",
  },
  {
    id: "proj-2",
    name: "lookbook",
    path: "~/Cedar studio/lookbook",
    branch: null,
    threadCount: 3,
    model: "claude-sonnet-5-5",
    lastOpenedAt: "2026-11-10T13:00:00Z",
  },
  {
    id: "proj-3",
    name: "newsletter",
    path: "~/Cedar studio/newsletter",
    branch: "draft/november",
    threadCount: 9,
    model: null,
    lastOpenedAt: "2026-11-12T16:00:00Z",
  },
  {
    id: "proj-4",
    name: "studio-floor-renovation-2027-with-a-very-long-project-name",
    path: "~/Cedar studio/projects/studio-floor-renovation-2027-with-a-very-long-project-name",
    branch: "feature/second-floor-delivery-and-cut-plan",
    threadCount: 0,
    model: null,
    lastOpenedAt: null,
  },
];
