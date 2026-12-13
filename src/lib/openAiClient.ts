import OpenAI from "openai";

/** Avoid gzip premature-close issues on some hosts (Render + node-fetch/undici). */
function openAiFetch(url: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]): ReturnType<typeof fetch> {
  const headers = new Headers(init?.headers ?? undefined);
  headers.set("Accept-Encoding", "identity");
  return fetch(url, { ...init, headers });
}

export function createOpenAiClient(apiKey: string): OpenAI {
  return new OpenAI({
    apiKey,
    maxRetries: 2,
    timeout: 120_000,
    fetch: openAiFetch as never,
  });
}