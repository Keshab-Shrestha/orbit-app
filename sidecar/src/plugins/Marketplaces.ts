const sources = {
  Codex: "https://raw.githubusercontent.com/openai/plugins/main/.agents/plugins/marketplace.json",
  Claude:
    "https://raw.githubusercontent.com/anthropics/claude-plugins-official/main/.claude-plugin/marketplace.json",
};

export function listingNames(data: unknown) {
  if (!data || typeof data !== "object" || !("plugins" in data) || !Array.isArray(data.plugins))
    throw Error();
  const names = new Set<string>();
  for (const entry of data.plugins) {
    if (
      typeof entry?.name === "string" &&
      /^[a-z0-9][a-z0-9._-]{0,79}$/i.test(entry.name) &&
      entry.policy?.installation !== "NOT_AVAILABLE"
    )
      names.add(entry.name.toLowerCase());
  }
  if (!names.size || names.size > 1200) throw Error();
  return [...names];
}

async function read(url: string, request: typeof fetch) {
  const response = await request(url, {
    redirect: "error",
    credentials: "omit",
    signal: AbortSignal.timeout(7000),
  });
  if (!response.ok || !response.body) throw Error();
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let text = "";
  try {
    while (true) {
      const part = await reader.read();
      if (part.done) break;
      text += decoder.decode(part.value, { stream: true });
      if (text.length > 1500000) throw Error();
    }
    return listingNames(JSON.parse(text + decoder.decode()));
  } finally {
    await reader.cancel().catch(() => {});
  }
}

export async function marketplaceNames(request = fetch) {
  return Object.fromEntries(
    await Promise.all(
      Object.entries(sources).map(async ([name, url]) => [
        name,
        await read(url, request).catch(() => null),
      ]),
    ),
  );
}

let cached: Promise<string> | undefined;
let expires = 0;
export function marketplaces() {
  if (!cached || performance.now() > expires) {
    expires = performance.now() + 60_000;
    cached = marketplaceNames().then((result) => {
      if (result.Codex && result.Claude) expires = performance.now() + 3600_000;
      return JSON.stringify(result);
    });
  }
  return cached;
}
