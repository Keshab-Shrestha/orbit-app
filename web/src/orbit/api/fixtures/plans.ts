import type { ReplyDraft } from "../types";

export const replyFixtures: ReadonlyArray<ReplyDraft> = [
  {
    id: "reply-1",
    app: "Mail",
    message:
      "Hi, can you move Thursday's shoot to Friday? The light is better and the model is free.",
    text: "Friday works for us. I will confirm the studio and send a new call sheet by the end of today.",
    state: "ready",
    createdAt: "2026-11-13T08:50:00Z",
  },
  {
    id: "reply-2",
    app: "Messages",
    message: "Did the tiles arrive?",
    text: "Not yet. The supplier says Monday. I will tell you the moment they are here.",
    state: "inserted",
    createdAt: "2026-11-12T17:10:00Z",
  },
  {
    id: "reply-3",
    app: "Slack",
    message:
      "Can someone check the footer? It looks off on mobile and the links go nowhere, I tried three of them and all returned the same page not found message.",
    text: "",
    state: "drafting",
    createdAt: "2026-11-13T09:00:00Z",
  },
  {
    id: "reply-4",
    app: "Mail",
    message: "Please send the invoice again.",
    text: "Sure, it is attached again. Sorry for the trouble.",
    state: "cancelled",
    createdAt: "2026-11-11T09:00:00Z",
  },
];
