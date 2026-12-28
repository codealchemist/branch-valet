# Security policy

## Report a vulnerability

Please report it in private, not in a public issue or pull request. Open the **Security** tab of this repository and choose **Report a vulnerability**. GitHub shows the report only to the maintainers. See [GitHub's guide](https://docs.github.com/en/code-security/security-advisories/guidance-on-reporting-and-writing-information-about-vulnerabilities/privately-reporting-a-security-vulnerability).

Say which commit you used, how to reproduce the problem and what an attacker gains. Do not include real keys or personal data of anyone.

This is a small project without a guaranteed response time or a bounty.

## Versions

Only the latest commit of the default branch gets fixes.

## What counts

The [security architecture](docs/security-architecture.md) describes what BranchValet protects and its known limits. These are examples of what matters most:

- An agent, or text from an issue, a pull request or a dependency, that runs something on the host, leaves its container or reaches a destination that the proxy should deny.
- A push, a comment or a review that skips the privacy, security or test checks, or your confirmation.
- A GitHub token, a provider sign-in or private data that ends up where it should not.

A limit that the documentation already names is not a vulnerability, but ideas to improve it are welcome as an issue.
