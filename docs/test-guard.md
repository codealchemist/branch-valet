# Test guard

An agent can make the checks pass by weakening a test instead of fixing the code. BranchValet compares the existing tests before and after the work, and each change that makes one weaker needs a written reason. The pull request shows the reasons, and the reviewing agent decides whether they hold.

## What it finds

| Change | Example |
| --- | --- |
| A test or a check was deleted | A `test(...)` block, a whole test file, or fewer checks inside a test |
| A test was turned off | `test.skip`, `todo`, `only`, `xit`, `{skip: true}`, `t.skip()` |
| A check asks for less | `equal` became `ok`, `a && b` became `a`, `=== 3` became `>= 3`, or the condition is always true |
| A limit in a config file is lower | Coverage thresholds, more excluded files, more retries or longer timeouts, in the files of Vitest, Jest, Playwright, Mocha, c8, nyc and similar |

Renamed, moved, split, merged and reformatted tests are recognized, and new tests are always fine. A check with a name counts as a test of its own, as in `ok('the crew rests', hours === 3)`.

A changed expected value, a replaced check or a changed test helper does not stop the work, because only the task says which value is right. The reviewer gets a list of them.

## When it runs

It runs right before the isolated tests, both for issues and for updates of pull requests, and takes a few seconds at most.

- **Issue work and work that was sent back:** without a reason, the tests do not run. The agent gets the list, and restores each test or explains it. This counts as one of the three verification attempts.
- **Conflict fixes:** a merge can lose a test of either side. The agent gets one more turn to restore it. If a change still has no reason, the **Tests** step stops.
- **Edit discussions:** the agent knows the rule. If it forgets a reason, the **Tests** step of the update stops and shows the list.

The work is compared with the base branch and with the pull request on GitHub. What one of them already did to a test is not reported again when a merge brings it in. A repair is also compared with the attempts that failed, so a new test cannot disappear because it failed.

## Reasons

The agent writes them to `.git/dispatcher-test-changes.json`, which is never committed:

```json
[{"file": "tests/door.test.js", "test": "door opens", "reason": "The issue removes the door."}]
```

Leave out `test` for a whole deleted file or for a config file. A different change of the same test needs a new reason. The reasons go through the same privacy check as the rest of the pull request summary, and appear there under **Changes to existing tests**.

## Limits

- It reads JavaScript and TypeScript tests. For Python, Go, Ruby, Java, Kotlin, C#, Swift, PHP and others it only notices deleted test files.
- It reads the text and does not run it, so it cannot see everything. A test that returns early, a fake that always answers what the test expects, or a check hidden in a helper of your project needs the reviewer.
- It does not judge the reasons. The reviewing agent does, and you merge.
- Changed npm scripts, CI files and files under `scripts/` are findings of the **Security** step.
