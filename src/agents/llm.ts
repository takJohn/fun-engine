import type { LLMProvider } from "../core/interfaces.js";
import type { LLMRequest, LLMResponse } from "../core/types.js";

/**
 * Deterministic mock LLM provider for offline development, CI, and testing
 * without API keys or network access.
 */
export class MockLLMProvider implements LLMProvider {
  readonly name = "mock";
  readonly model = "mock-designer-v1";

  async complete(request: LLMRequest): Promise<LLMResponse> {
    const lastUserMessage =
      [...request.messages].reverse().find((m) => m.role === "user")?.content ??
      "";

    if (request.responseFormat === "json") {
      // Extract tunable parameter keys if present in prompt so mock hypotheses stay valid
      const isOverheat = lastUserMessage.toLowerCase().includes("overheat");
      const hypotheses = isOverheat
        ? [
            {
              title: "Faster Red Zone Ramp With Tighter Overheat Lockout",
              observation:
                "Baseline telemetry suggests aggressive and intermediate players spend limited time in the 80-100% Red Zone before waves end.",
              proposedChange:
                "Moderately increase heatGainMult and slightly tighten lockoutDurationMult so players reach Red Zone and Overheat Specials more rhythmically.",
              expectedHumanImpact:
                "Players should feel sharper chase-the-heat momentum and more expressive special timing without trivializing enemy patterns.",
              risks: [
                "If heat builds too fast, the Red Zone could feel constant rather than earned.",
              ],
              parameterOverrides: {
                heatGainMult: 1.15,
                lockoutDurationMult: 0.9,
              },
            },
            {
              title: "Snappier Shoulder Weapon Cadence For Mid-Wave Burst",
              observation:
                "Novice and intermediate personas underutilize shoulder bursts during dense drone formations.",
              proposedChange:
                "Reduce shoulderCdMult slightly while keeping base damage unchanged to encourage weaving primary and shoulder weapons.",
              expectedHumanImpact:
                "More rhythmic weapon switching and stronger kinesthetic punch during wave transitions.",
              risks: [
                "Excessive shoulder availability could reduce reliance on primary aiming.",
              ],
              parameterOverrides: {
                shoulderCdMult: 0.85,
              },
            },
          ]
        : [
            {
              title: "Baseline Risk-Reward Tuning Experiment",
              observation:
                "Baseline telemetry indicates room to improve pacing and decision clarity.",
              proposedChange:
                "Adjust core pacing parameter modestly to test human-perceived responsiveness and fairness.",
              expectedHumanImpact:
                "More engaging risk-reward decisions without trivializing challenge.",
              risks: ["May shift pacing away from intended rhythm."],
              parameterOverrides: {},
            },
          ];

      return {
        content: JSON.stringify({ hypotheses }, null, 2),
        model: this.model,
        provider: this.name,
      };
    }

    return {
      content:
        "MockLLMProvider response: analyze baseline telemetry and gather human playtest feedback before promoting changes.",
      model: this.model,
      provider: this.name,
    };
  }
}

export interface GeminiProviderOptions {
  apiKey?: string;
  model?: string;
  baseUrl?: string;
}

/**
 * Gemini API LLMProvider using Node's native fetch (zero extra dependencies).
 * Configured via `GEMINI_API_KEY` (and optional `FUN_ENGINE_GEMINI_MODEL`).
 */
export class GeminiLLMProvider implements LLMProvider {
  readonly name = "gemini";
  readonly model: string;
  private readonly apiKey: string;
  private readonly baseUrl: string;

  constructor(options: GeminiProviderOptions = {}) {
    const apiKey = options.apiKey ?? process.env.GEMINI_API_KEY;
    if (!apiKey) {
      throw new Error(
        "GeminiLLMProvider requires GEMINI_API_KEY in environment or options.apiKey.",
      );
    }
    this.apiKey = apiKey;
    this.model =
      options.model ?? process.env.FUN_ENGINE_GEMINI_MODEL ?? "gemini-2.5-flash";
    this.baseUrl =
      options.baseUrl ?? "https://generativelanguage.googleapis.com/v1beta";
  }

  async complete(request: LLMRequest): Promise<LLMResponse> {
    const systemParts = request.messages
      .filter((m) => m.role === "system")
      .map((m) => ({ text: m.content }));

    const contents = request.messages
      .filter((m) => m.role !== "system")
      .map((m) => {
        const parts: Array<Record<string, unknown>> = [{ text: m.content }];
        if (m.images && m.images.length > 0) {
          for (const img of m.images) {
            parts.push({
              inlineData: {
                mimeType: img.mimeType,
                data: img.base64Data,
              },
            });
          }
        }
        return {
          role: m.role === "assistant" ? "model" : "user",
          parts,
        };
      });

    const body: Record<string, unknown> = {
      contents,
      generationConfig: {
        temperature: request.temperature ?? 0.7,
        maxOutputTokens: request.maxTokens ?? 2048,
        ...(request.responseFormat === "json"
          ? { responseMimeType: "application/json" }
          : {}),
      },
    };

    if (systemParts.length > 0) {
      body.systemInstruction = { parts: systemParts };
    }

    const url = `${this.baseUrl}/models/${encodeURIComponent(this.model)}:generateContent?key=${encodeURIComponent(this.apiKey)}`;
    const res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });

    if (!res.ok) {
      const errorText = await res.text();
      throw new Error(
        `Gemini API request failed (${res.status}): ${errorText}`,
      );
    }

    const json = (await res.json()) as {
      candidates?: Array<{
        content?: { parts?: Array<{ text?: string }> };
      }>;
      usageMetadata?: {
        promptTokenCount?: number;
        candidatesTokenCount?: number;
      };
    };

    const content =
      json.candidates?.[0]?.content?.parts
        ?.map((p) => p.text ?? "")
        .join("") ?? "";

    return {
      content,
      model: this.model,
      provider: this.name,
      usage: {
        inputTokens: json.usageMetadata?.promptTokenCount,
        outputTokens: json.usageMetadata?.candidatesTokenCount,
      },
    };
  }
}

export function createLLMProvider(options?: {
  provider?: "auto" | "mock" | "gemini";
  model?: string;
}): LLMProvider {
  const mode = options?.provider ?? "auto";
  if (mode === "mock") {
    return new MockLLMProvider();
  }
  if (mode === "gemini") {
    return new GeminiLLMProvider({ model: options?.model });
  }
  if (process.env.GEMINI_API_KEY) {
    return new GeminiLLMProvider({ model: options?.model });
  }
  return new MockLLMProvider();
}
