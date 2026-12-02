import { builtinProviders } from "@earendil-works/pi-ai/providers/all";
import type { ProviderConfig, ProviderModelConfig } from "@earendil-works/pi-coding-agent";

export const PROVIDER_ID = "baseten-decisions";

// Baseten serves decision models over TypeSafe's System One protocol, so classification
// reuses Pi's TypeSafe implementation against Baseten's base URL.
const SYSTEM_ONE_API = "typesafe-system-one";

// Models, context limits, and prices from Baseten's GET /v1/models. Its docs table lists
// 131,072-token limits for groundhog-1 and bison-1; this keeps the values the server reports.
// Images are omitted: Baseten takes them in state.messages, which no Pi System One image mode sends.
const MODELS: ReadonlyArray<
  [id: string, name: string, contextWindow: number, inputPerMillion: number]
> = [
  ["decision-models/baseten-joey-2b-latest", "Baseten joey-1", 16384, 0.01],
  ["decision-models/baseten-elephant-9b-latest", "Baseten elephant-1", 16384, 0.035],
  ["decision-models/baseten-groundhog-latest", "Baseten groundhog-1", 16384, 0.035],
  ["decision-models/baseten-mammoth-27b-latest", "Baseten mammoth-1", 16384, 0.1],
  ["decision-models/baseten-bison-latest", "Baseten bison-1", 135168, 0.1],
];

export default function (pi: {
  registerProvider(name: string, config: ProviderConfig): void;
}): void {
  const systemOne = builtinProviders().find((provider) => provider.id === "typesafe")?.classify;
  if (!systemOne) throw new Error("Pi's built-in System One classifier is unavailable");

  // No apiKey: an extension key would take precedence over models.json, where users choose
  // an environment variable or a secret-manager command for this provider.
  pi.registerProvider(PROVIDER_ID, {
    name: "Baseten decision models",
    baseUrl: "https://inference.baseten.co/v1",
    models: MODELS.map(
      ([id, name, contextWindow, input]): ProviderModelConfig => ({
        type: "classifier",
        id,
        name,
        api: SYSTEM_ONE_API,
        input: ["text"],
        cost: { input, output: 0, cacheRead: 0, cacheWrite: 0 },
        contextWindow,
      }),
    ),
    classifiers: { [SYSTEM_ONE_API]: { classify: systemOne } },
  });
}
