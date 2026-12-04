// Klein, afhankelijkheidsvrij aanroepen van een taalmodel via een
// OpenAI-compatibele chat-API. Werkt met:
//
// 1. Vercel AI Gateway (standaard op Vercel): $5 gratis tegoed per maand.
//    Op Vercel is geen sleutel nodig (OIDC-token van de functie); lokaal of
//    elders: AI_GATEWAY_API_KEY.
// 2. Google Gemini API direct: GEMINI_API_KEY (gratis tier via
//    https://aistudio.google.com; let op: op de gratis tier mag Google de
//    invoer gebruiken om producten te verbeteren).
//
// AI_MODEL overschrijft het model (bv. "google/gemini-2.5-flash" voor de
// gateway of "gemini-2.5-flash" voor Gemini direct).

export type ChatMessage = { role: "system" | "user" | "assistant"; content: string };

type Provider = { name: "gateway" | "gemini"; url: string; key: string; model: string };

const GATEWAY_URL = "https://ai-gateway.vercel.sh/v1/chat/completions";
const GEMINI_URL = "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions";

export function resolveProvider(oidcFromRequest?: string | null): Provider | null {
  const model = process.env.AI_MODEL?.trim();
  if (process.env.AI_GATEWAY_API_KEY) {
    return { name: "gateway", url: GATEWAY_URL, key: process.env.AI_GATEWAY_API_KEY, model: model || "google/gemini-2.5-flash-lite" };
  }
  if (process.env.GEMINI_API_KEY) {
    return { name: "gemini", url: GEMINI_URL, key: process.env.GEMINI_API_KEY, model: model || "gemini-2.5-flash-lite" };
  }
  const oidc = oidcFromRequest || process.env.VERCEL_OIDC_TOKEN;
  if (oidc) {
    return { name: "gateway", url: GATEWAY_URL, key: oidc, model: model || "google/gemini-2.5-flash-lite" };
  }
  return null;
}

export class AiError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
  }
}

export async function chat(
  provider: Provider,
  messages: ChatMessage[],
  options: { maxTokens?: number; temperature?: number; timeoutMs?: number } = {}
): Promise<string> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), options.timeoutMs ?? 25_000);
  try {
    const res = await fetch(provider.url, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${provider.key}` },
      body: JSON.stringify({
        model: provider.model,
        messages,
        temperature: options.temperature ?? 0.2,
        max_tokens: options.maxTokens ?? 900,
      }),
      signal: controller.signal,
    });
    if (!res.ok) {
      const detail = (await res.text().catch(() => "")).slice(0, 300);
      console.error(`AI (${provider.name}/${provider.model}) gaf ${res.status}: ${detail}`);
      if (res.status === 429) {
        throw new AiError("De AI is even te druk of het gratis tegoed is op. Probeer het later opnieuw.", 429);
      }
      throw new AiError("De AI gaf geen antwoord. Probeer het opnieuw.", 502);
    }
    const data = (await res.json()) as { choices?: { message?: { content?: string | null } }[] };
    const text = data.choices?.[0]?.message?.content?.trim();
    if (!text) throw new AiError("De AI gaf een leeg antwoord. Probeer het opnieuw.", 502);
    return text;
  } catch (error) {
    if (error instanceof AiError) throw error;
    if ((error as Error).name === "AbortError") {
      throw new AiError("De AI deed er te lang over. Probeer het opnieuw.", 504);
    }
    console.error("AI-aanroep mislukt:", error);
    throw new AiError("De AI is niet bereikbaar. Probeer het opnieuw.", 502);
  } finally {
    clearTimeout(timer);
  }
}
