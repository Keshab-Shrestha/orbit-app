// @effect-diagnostics-next-line nodeBuiltinImport:off -- Runs in the Vite server, before any Effect runtime.
import * as NodeNet from "node:net";

import type { Plugin } from "vite-plus";

/** The sign-in cookie of one Orbit service: `orbit_session_<port>`, with a hash in web mode. */
const SESSION_COOKIE = /^orbit_session_(\d{1,5})(?:_[0-9a-f]+)?$/;

/** True only when nothing listens on the port. A slow answer or another error keeps the cookie. */
const isPortClosed = (port: number) =>
  new Promise<boolean>((done) => {
    const socket = NodeNet.connect({ host: "127.0.0.1", port });
    const end = (closed: boolean) => {
      socket.destroy();
      done(closed);
    };
    socket.setTimeout(500, () => end(false));
    socket.once("connect", () => end(false));
    socket.once("error", (error: NodeJS.ErrnoException) => end(error.code === "ECONNREFUSED"));
  });

/**
 * The service gets a new port at each start, and its sign-in cookie has that port in its name. A browser sends the
 * cookies of all ports of a host, so the old ones pile up until the header is too large and no page opens (HTTP 431).
 * Each page load deletes the cookies of services that stopped. Another Orbit that runs on this Mac stays signed in.
 */
export function staleSessionCookiesPlugin(): Plugin {
  return {
    name: "orbit:stale-session-cookies",
    apply: "serve",
    configureServer(server) {
      server.middlewares.use((request, response, next) => {
        if (!request.headers.accept?.includes("text/html") || !request.headers.cookie) return next();
        const found = request.headers.cookie.split(";").flatMap((cookie) => {
          const name = cookie.split("=")[0]!.trim();
          const port = Number(SESSION_COOKIE.exec(name)?.[1]);
          return port > 0 && port < 65_536 ? [{ name, port }] : [];
        });
        void Promise.all(found.map(async (cookie) => ((await isPortClosed(cookie.port)) ? [cookie.name] : []))).then((old) => {
          for (const name of old.flat()) response.appendHeader("Set-Cookie", `${name}=; Path=/; Max-Age=0; HttpOnly; SameSite=Lax`);
          next();
        }, next);
      });
    },
  };
}
