# Release

`.github/workflows/release.yml` publishes the package to npm when a tag `vX.Y.Z` is pushed.
The tag must equal the version in `package.json`.
The workflow checks the registry signatures of the pinned dependencies, builds, runs the unit and end-to-end tests, and publishes with provenance.
The package ships `npm-shrinkwrap.json`, so npm installs exactly the tested dependency tree, the indirect dependencies included.
npm installs every entry of a shipped shrinkwrap, the dev entries too, so the workflow runs `scripts/shrinkwrap.mjs` just before it publishes.
That script removes the dev entries; the repository keeps the full file.
Yarn, pnpm and Bun ignore that file.

The owner decided to publish with no security review; `PLAN.md` (section "Security") and the README record it.

## One-time setup

npm trusted publishing works only for a package that already exists on npm, so the first version needs a token once.

1. On npmjs.com, make a granular access token that can publish packages, with a short expiry.
2. In the GitHub repository settings, open Environments and create the environment `npm`.
   Add the token as the environment secret `NPM_TOKEN`.
   Optionally add a required reviewer, and allow deployments only from tags `v*`.
3. Push the tag: `git tag v0.1.0` and `git push origin v0.1.0`.
   npm first tries OIDC, which fails because the package does not exist yet, and then uses the token.
4. On npmjs.com, open the package settings, then "Trusted publishing", and add GitHub Actions with the user `dvolgyes`, the repository `pfs`, the workflow `release.yml` and the environment `npm`.
5. Delete the `NPM_TOKEN` secret, and revoke the token on npmjs.com.
6. In the package settings, under "Publishing access", select "Require two-factor authentication and disallow tokens".
   Trusted publishing continues to work.

## Each release

1. Run `npm version X.Y.Z --no-git-tag-version`, which updates `package.json` and `npm-shrinkwrap.json`.
2. Commit, push `main`, and wait for the CI workflow to pass.
3. Run `git tag vX.Y.Z` and `git push origin vX.Y.Z`.

## Known vulnerabilities

The pre-commit hook `npm-audit` fails when any pinned dependency has a published advisory, or when the advisory service cannot be reached.
CI runs the same hook on every push.
Update the dependency in a follow-up release.
To commit while an advisory has no fix yet, run `SKIP=npm-audit git commit`, and record the advisory in the commit message.
