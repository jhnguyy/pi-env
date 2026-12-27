# integrations.sh

[integrations.sh](https://integrations.sh/) is a registry of the MCP servers, OpenAPI specs, GraphQL endpoints and CLIs that services offer, with the credentials each needs.

- One service: `https://integrations.sh/api/{domain}/surface`, such as `github.com` for `{domain}`.
- Every service: `https://integrations.sh/api.json`. It is large, so filter it instead of reading it whole.

Facts marked `detected` can be checked again by machine. Those marked `discovered` were read from the service's documentation.
