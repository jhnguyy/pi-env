# Baseten decision models

The `baseten-decisions` extension registers [Baseten's decision models](https://docs.baseten.co/inference/model-apis/decision-models) as Pi classifiers. Decision models answer typed choice, yes/no, and score questions with probabilities. They do not appear in `/model`; scripts reach them through [codemode](https://docs.pi.dev/latest/codemode#classify).

Pi's built-in `baseten` provider serves Baseten's chat models only. This extension uses a separate provider, `baseten-decisions`, so the built-in catalog stays unchanged.

## Configure the API key

The extension sets no key. Add one for `baseten-decisions` in `~/.pi/agent/models.json`, either from an environment variable or from a secret-manager command, which Pi runs on each request:

```json
{
  "providers": {
    "baseten-decisions": { "apiKey": "$BASETEN_API_KEY" }
  }
}
```

```json
{
  "providers": {
    "baseten-decisions": { "apiKey": "!op read 'op://<vault>/<item>/credential'" }
  }
}
```

Without a key, `models.getAvailableOfType("classifier")` does not list the models.

## Classify

```js
const result = await models.classify(
  { provider: "baseten-decisions", id: "decision-models/baseten-joey-2b-latest" },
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
);
return result.answers.refund;
```

## Limits

The models take text only. Baseten accepts images as `image_url` parts in `state.messages`, which Pi's System One client does not send.

The [extension](../src/extensions/baseten-decisions/index.ts) lists the models, context limits, and prices that Baseten's `/v1/models` reported when it was written. A model Baseten adds later needs a new entry there.
