/** The AI providers the in-app chat can use. Rust holds the real addresses; this is what the UI shows. */

export type ProviderId =
  "anthropic" | "openai" | "xai" | "deepseek" | "gemini" | "mistral" | "groq" | "openrouter" | "custom";

export interface ProviderInfo {
  id: ProviderId;
  name: string;
  /** Suggested model; the user can type any other. */
  model: string;
  /** Where to create a key. */
  keyPage: string;
  keyHint: string;
}

/** "OpenAI (ChatGPT models)" -> "OpenAI". */
export function shortName(info: ProviderInfo): string {
  return info.name.split(" (")[0] ?? info.name;
}

const FALLBACK: ProviderInfo = {
  id: "anthropic",
  name: "Anthropic (Claude)",
  model: "claude-opus-5-5",
  keyPage: "console.anthropic.com",
  keyHint: "sk-ant-…",
};

export const PROVIDERS: readonly ProviderInfo[] = [
  {
    id: "anthropic",
    name: "Anthropic (Claude)",
    model: "claude-opus-5-5",
    keyPage: "console.anthropic.com",
    keyHint: "sk-ant-…",
  },
  {
    id: "openai",
    name: "OpenAI (ChatGPT models)",
    model: "gpt-5",
    keyPage: "platform.openai.com/api-keys",
    keyHint: "sk-…",
  },
  { id: "xai", name: "xAI (Grok)", model: "grok-4", keyPage: "console.x.ai", keyHint: "xai-…" },
  {
    id: "deepseek",
    name: "DeepSeek",
    model: "deepseek-chat",
    keyPage: "platform.deepseek.com/api_keys",
    keyHint: "sk-…",
  },
  {
    id: "gemini",
    name: "Google Gemini",
    model: "gemini-2.5-pro",
    keyPage: "aistudio.google.com/apikey",
    keyHint: "AIza…",
  },
  {
    id: "mistral",
    name: "Mistral",
    model: "mistral-large-latest",
    keyPage: "console.mistral.ai",
    keyHint: "",
  },
  {
    id: "groq",
    name: "Groq",
    model: "llama-3.3-70b-versatile",
    keyPage: "console.groq.com/keys",
    keyHint: "gsk_…",
  },
  {
    id: "openrouter",
    name: "OpenRouter (many models)",
    model: "openai/gpt-5",
    keyPage: "openrouter.ai/keys",
    keyHint: "sk-or-…",
  },
  {
    id: "custom",
    name: "Local or custom (Ollama, LM Studio, …)",
    model: "llama3.1:8b",
    keyPage: "",
    keyHint: "",
  },
];

export function providerInfo(id: ProviderId): ProviderInfo {
  return PROVIDERS.find((p) => p.id === id) ?? FALLBACK;
}
