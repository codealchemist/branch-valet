# Third-party notices

BranchValet is under the [MIT license](LICENSE), except for this file:

## tools/agent-sandbox/browser-seccomp.json

Derived from the [seccomp profile of Playwright v1.57.0](https://github.com/microsoft/playwright/blob/v1.57.0/utils/docker/seccomp_profile.json), under the [Apache License 2.0](LICENSES/Apache-2.0.txt). **Modified for BranchValet:** it also allows `chroot`, which Chromium's own sandbox needs.

The notice of Playwright:

> Playwright
> Copyright (c) Microsoft Corporation
>
> This software contains code derived from the Puppeteer project (https://github.com/puppeteer/puppeteer),
> available under the Apache 2.0 license (https://github.com/puppeteer/puppeteer/blob/master/LICENSE).
