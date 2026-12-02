import type { ClassifierApi, ClassifierModel } from "@earendil-works/pi-ai";
import type { ProviderConfig } from "@earendil-works/pi-coding-agent";
import { describe, expect, it } from "vitest";
import register, { PROVIDER_ID } from "../index";

function registered(): ProviderConfig {
  const configs: Array<[string, ProviderConfig]> = [];
  register({
    registerProvider: (name, config) => {
      configs.push([name, config]);
    },
  });
  expect(configs.map(([name]) => name)).toEqual([PROVIDER_ID]);
  return configs[0][1];
}

describe("baseten-decisions", () => {
  it("leaves the API key to models.json", () => {
    expect(registered().apiKey).toBeUndefined();
  });

  it("sends decision requests to Baseten's System One endpoint", async () => {
    const config = registered();
    const entry = config.models?.find(
      (model) => model.id === "decision-models/baseten-joey-2b-latest",
    );
    if (entry?.type !== "classifier") throw new Error("missing joey-1 classifier");
    const model = {
      ...entry,
      provider: PROVIDER_ID,
      baseUrl: config.baseUrl!,
    } as ClassifierModel<ClassifierApi>;
    const classify = config.classifiers?.["typesafe-system-one"]?.classify;
    if (!classify) throw new Error("missing System One classifier");

    const requests: Array<{ url: string; body: unknown; authorization: string | null }> = [];
    const result = await classify(
      model,
      {
        state: { ticket: "I was charged twice." },
        questions: {
          refund: {
            type: "bool",
            instructions: "Is the customer asking for a refund?",
            criteria: { true: "Refund request", false: "No refund request" },
          },
        },
      },
      {
        apiKey: "test-key",
        fetch: async (input, init) => {
          requests.push({
            url: String(input),
            body: JSON.parse(String(init?.body)),
            authorization: new Headers(init?.headers).get("authorization"),
          });
          return Response.json({
            model: model.id,
            answers: { refund: { type: "noul", noul: 0.99 } },
          });
        },
      },
    );

    expect(requests).toEqual([
      {
        url: "https://inference.baseten.co/v1/systemone",
        body: expect.objectContaining({
          model: model.id,
          questions: { refund: expect.objectContaining({ type: "noul" }) },
        }),
        authorization: "Bearer test-key",
      },
    ]);
    expect(result.stopReason).toBe("stop");
    expect(result.answers.refund).toEqual({ type: "bool", probability: 0.99 });
  });
});
