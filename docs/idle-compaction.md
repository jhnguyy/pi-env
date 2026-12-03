# Idle compaction

The `idle-compaction` extension compacts a session that sat idle long enough for its prompt cache to expire. The first request after a long pause would otherwise rewrite the whole context to the cache; after compaction it writes the smaller compacted context.

## Enable it

The extension is off by default. Enable it in `~/.pi/agent/settings.json` or a project's `.pi/settings.json`:

```json
{
  "idleCompaction": { "enabled": true, "minContextTokens": 50000 }
}
```

`minContextTokens` (default 50000) skips sessions whose context is too small for compaction to pay for its summary.

## Behavior

When a run settles, the extension reads the cache lifetime from the model's [`promptCache`](https://pi.dev/docs/models#prompt-cache-lifetimes) for the active retention (`PI_CACHE_RETENTION`). Models without a lifetime are left alone; tune lifetimes per provider or model in `models.json`, not here.

1. Just after the point where Pi's cache warmer decides whether to refresh, if no refresh happened, the extension asks the session model for a summary. The request replays the last request, which is still cached, and appends the reply and a summary instruction, so its input is read from the cache.
2. Once the cache has expired, if the session is still idle on the same entry, the extension calls Pi's compaction. Reading the cache for the summary refreshes it, so expiry is one cache lifetime after the summary request. Pi chooses the cut point and kept messages as usual; the extension supplies the prepared summary through `session_before_compact`.

A new prompt before expiry cancels both steps and keeps the warm context. Each idle period compacts at most once. If no summary was prepared, for example because the model uses budget-based Anthropic thinking that a replay would change, Pi's own summarization runs at compaction time.

## Limits

- A summary prepared for a session the user never returns to is spent without benefit.
- Pi does not carry file lists forward from extension-provided compactions, so the next compaction lists only files touched after this one.
- The summary request reuses the cache only when the provider serializes the replayed request identically. Check `cacheRead` on the compaction's usage to confirm.
