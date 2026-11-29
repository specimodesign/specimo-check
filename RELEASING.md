# Releasing

1. Bump `version` in `package.json` and commit to `main`.
2. Tag and push: `git tag v0.1.1 && git push origin v0.1.1`.
3. The **Release** workflow tests and publishes to npm through trusted publishing (OIDC). No npm token exists;
   each version on npm shows a provenance link back to the exact workflow run and commit.

The workflow runs in the `npm` environment, so releases can require approval in the repository settings.
