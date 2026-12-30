# Updates

## New versions of BranchValet

An installed BranchValet looks for a new version when it opens, and then every 8 hours while it stays open. It does so in the background, and nothing waits for it. It asks npm for the version and GitHub for its notes, and sends nothing about you or your repositories.

- **While you work**, the header shows **⬆️ update available**. Nothing else changes.
- **The next time that you run `branch-valet`**, it shows the version with a short summary and a link to the changelog. Choose **Update now** or **Later**. Nothing is installed without your answer.
- **`branch-valet update`** looks and installs at once.

An update replaces the files of the program. So it first waits until no console, dashboard, connector or agent of this copy runs, and says which one it waits for. It then runs `npm install -g branch-valet@<version>`. If that fails, npm keeps the version that you had. After an update, the agent images can be outdated: restart the containers from the console (**a**, its number, then **r**).

To look less often or never, change `updates.checkHours` in the [personal settings](settings.md#personal-settings). A [checkout](development.md) is updated with Git and never looks.

## Pinned versions

Everything that ends up around an agent has an exact version, so a build gives the same result until someone changes a file in this repository.

| What | Where |
| --- | --- |
| The tool of each agent, such as Claude Code | `package.json` in its folder of [`agents/adapters`](../tools/agent-sandbox/agents/adapters), with a lockfile |
| Browser driver of the live tests | [`tools/agent-sandbox/browser`](../tools/agent-sandbox/browser/package.json), with a lockfile |
| uv and the Python packages for the scripts of [BMAD 7](bmad.md) | [`tools/agent-sandbox/python/wheels.txt`](../tools/agent-sandbox/python/wheels.txt), with their digests |
| Base images | The digest in each `FROM` of [`tools/agent-sandbox`](../tools/agent-sandbox) |
| System call filter of the Codex container | [`codex-seccomp.json`](../tools/agent-sandbox/codex-seccomp.json), a copy of [Docker's default](https://github.com/moby/profiles/blob/seccomp/v0.3.0/seccomp/default.json) with five more calls |
| Packages of the consoles | [`package.json`](../package.json), with a lockfile |
| OSV-Scanner and Gitleaks | The digests in [`tool-images.mjs`](../src/tool-images.mjs) |

Debian packages inside the images, such as Git and Squid, are not pinned. They come from Debian's signed repository when an image is built.

## Automatic updates of pinned versions

[Dependabot](../.github/dependabot.yml) looks for new versions once a week and opens a pull request for each. A version must be **three days old** first, because most malicious releases are found and withdrawn within that time. Nothing is merged by itself. After you merge one, restart the agent containers (**a**, its number, then **r**), which rebuilds the images.

Dependabot does not know the digests in `tool-images.mjs` or the filter in `codex-seccomp.json`, and neither the files in `wheels.txt`. Change the digests by hand, then run `npm run security:setup`. For `wheels.txt`, copy the address and the SHA-256 of each file from its page on [PyPI](https://pypi.org), for `x86_64` and `aarch64`. They must fit the Python of the base image, now 3.11.

## Urgent security fixes

Do not wait three days for a fix of a vulnerability that is being used. Change the version by hand:

1. For an npm package, run `npm install --package-lock-only --save-exact NAME@VERSION` in the folder of its `package.json`. For an image, copy the new digest from its registry.
2. Read what changed and run `npm test`.
3. Restart the agent containers.

The wait does not apply to the pull requests that Dependabot opens for known vulnerabilities, if you turn on **Dependabot security updates** in the settings of the repository.
