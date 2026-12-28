# Updates of pinned versions

Everything that ends up around an agent has an exact version, so a build gives the same result until someone changes a file in this repository.

| What | Where |
| --- | --- |
| Claude Code and Codex | [`tools/agent-sandbox/clis`](../tools/agent-sandbox/clis/package.json), with a lockfile |
| Browser driver of the live tests | [`tools/agent-sandbox/browser`](../tools/agent-sandbox/browser/package.json), with a lockfile |
| Base images | The digest in each `FROM` of [`tools/agent-sandbox`](../tools/agent-sandbox) |
| Packages of the consoles | [`package.json`](../package.json), with a lockfile |
| OSV-Scanner and Gitleaks | The digests in [`tool-images.mjs`](../src/tool-images.mjs) |

Debian packages inside the images, such as Git and Squid, are not pinned. They come from Debian's signed repository when an image is built.

## Automatic updates

[Dependabot](../.github/dependabot.yml) looks for new versions once a week and opens a pull request for each. A version must be **three days old** first, because most malicious releases are found and withdrawn within that time. Nothing is merged by itself. After you merge one, restart the agent containers (**c** or **C**, then **r**), which rebuilds the images.

Dependabot does not know the digests in `tool-images.mjs`. Change those by hand, then run `npm run security:setup`.

## Urgent security fixes

Do not wait three days for a fix of a vulnerability that is being used. Change the version by hand:

1. For an npm package, run `npm install --package-lock-only --save-exact NAME@VERSION` in the folder of its `package.json`. For an image, copy the new digest from its registry.
2. Read what changed and run `node --test tests/*.test.mjs`.
3. Restart the agent containers.

The wait does not apply to the pull requests that Dependabot opens for known vulnerabilities, if you turn on **Dependabot security updates** in the settings of the repository.
