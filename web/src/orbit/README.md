# Orbit pages

This folder holds the Orbit pages of the web app. Edit it freely (ADR-006).

## Layout

- `orbitPages.ts`: one list of all pages (id, path, label, icon). The sidebar and the stubs read it.
- `pages/<Page>.tsx`: the component of one page. Each page has its own file.
- `ui/`: small parts for every page (`OrbitPage`, `StatusDot`, `EmptyState`, `Card`, `Chip`, `IconButton`, `Mono`, `Section`, `KeyValue`).
- `api/`: the data layer. Pages read data only through `OrbitApi`.
- `pages/Memory.tsx`: one page with two tabs (ADR-014). Tab `facts` (facts, episodes) is in this file. Tab `brain` (notes graph) is `pages/MemoryGraph.tsx`. The tab is the `tab` search value of `/orbit/memory`. `/orbit/brain` redirects to `/orbit/memory?tab=brain`.
- `pages/Work.tsx` (Board, Inbox), `pages/Library.tsx` (Skills, Plugins) and `pages/Automations.tsx` (Flows, Drafts) are merged pages (ADR-015). Same pattern: `pageTabs.tsx` holds the tabs and `parseTab`, the route reads the `tab` search value. The old routes `/orbit/board`, `/orbit/plans`, `/orbit/skills`, `/orbit/plugins`, `/orbit/replies` redirect to the new page with `?tab=`. `/orbit/backup` redirects to `/settings/providers`. `pages/Backup.tsx` stays: Settings embeds it.
- `nav/OrbitRail.tsx`: the icon rail on the left edge (Chats toggle, Agents, Work, Automations, Memory, Library; pull requests, usage, settings).
- `orbit.css`: Orbit tokens (status colours, type scale).

## Rules

- Use only `import { ... } from "../api"` and `"../ui"` in a page.
- Use tokens, not hex values. Use a dot with a word for status.
- Keep a file under 400 lines. Do not use `any`.
- Do not edit a route file. Do not edit `routeTree.gen.ts` by hand.

## How to build a page

1. Open `pages/<Page>.tsx`. The route file `routes/_chat.orbit.<id>.tsx` already exists. Do not change it.
2. Add the data call. If `OrbitApi` lacks a method, add it to `api/orbitApi.ts` and to the types in `api/types.ts`.
3. Implement the method in `api/mockApi.ts` (or `api/mockBrain.ts`). Add fixtures in `api/fixtures/`. Use fictional data, 4 to 6 items, some long texts, some off or failed states.
4. In the page, call `useOrbitQuery(["agents"], load)`. `load` must be stable: use `useCallback`. The page reloads when the area changes.
5. Cover five states: loading, empty (`EmptyState`), error, populated, edge (long text).
6. Add tests: a round trip in `api/mockApi.test.ts`, and a render test next to the page (`renderToStaticMarkup` works in the unit project).
7. Run `pnpm --filter @orbit/web run typecheck`, `pnpm exec vp test run --project unit src/orbit` (in `web/`), `sh scripts/check-names.sh`.
8. Look at the page in the running app. Check Void and Daylight.

## Buttons

- Use the upstream `Button` from `components/ui/button` for every action button on an Orbit page. Write `size="orbit"` and always name the `variant` (ADR-042).
- Variants: `default` for the main action, `outline` for a normal action, `ghost` for a quiet action, `destructive-outline` for a danger action, `destructive` for a confirm step.
- Use `IconButton` from `../ui` for an icon-only button. It needs `label`.
- Use `ConfirmButton` (`knowledge/controls`) for a two-step delete.
- Do not make a new button class. Rows, cards, chips, tabs and switches stay as their own parts.

## The data switch

`ORBIT_API` has three values (ADR-023):

- `auto` (default). Inside Orbit.app the page asks `/orbit/api/health` and uses the live client. In a plain browser tab it uses the mock.
- `live`. Every area comes from the Orbit data service (`api/liveApi.ts`, `liveOrbitApi` in `api/composeApi.ts`): nothing comes from the mock (ADR-028). An area with no real source yet answers a `status()` call, and its page says "not connected yet". If the service is down, the pages show the error.
- `mock`. Fixtures in memory (`api/mockApi.ts`).

The contract is `core/API.md`. `api/orbitContract.ts` is the one test suite that both the mock and the live client must pass (it calls `orbitAutomationsContract.ts`, `orbitLibraryContract.ts` and `orbitHomeContract.ts`). When the mock and the live service differ on purpose, the contract asks `status()`, and for the live client it pins the honest answer.

## Themes

Void (dark, default) and Daylight (light) are built-in themes: `orbit-void` and `orbit-daylight` in `packages/shared/src/orbitThemePalettes.ts`. The first-paint copy is in `web/index.html`.
