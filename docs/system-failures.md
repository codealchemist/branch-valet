# System failures

A job can fail because of the work, such as a failed test, or because of the computer: Docker does not answer, the disk is full, memory is short. BranchValet tells them apart, looks for the cause and shows it.

**It only records and shows.** It does not pause, clean or stop anything. It is plain code on the Mac, and no agent takes part.

## What counts

The kind comes from BranchValet's own commands and their exit codes. The text of an error never decides, because it can come from the project or from an agent.

| Failure | Counts as a system failure |
| --- | --- |
| Docker does not answer after three tries, or a Docker command runs out of time | Yes |
| The Mac has no disk space for a file | Yes |
| Installing the dependencies runs out of time | Yes |
| Docker cannot start a container, or a container is killed | Yes |
| GitHub, an agent, or the download of packages or the OSV database fails | Only if the connection to GitHub or npm, Docker or the agent's container fails right after |
| Another Docker, Git or GitHub command fails | Only if Docker or the agent's container fails right after |
| Failed tests, tests over 5 minutes, findings of a review, usage limits, a job that you stopped | No |

A failure within 2 minutes after the Mac woke up or the agent's container started is recorded and shown on its issue, but not at the top of the lists.

## The readings

Right after a failure, BranchValet takes all the readings at the same time, for up to 15 seconds. One that does not answer does not hide the others.

| Cause | It is a problem when |
| --- | --- |
| Mac disk | Under 10 GB free |
| Docker disk, shared by all containers | Under 5 GB free |
| Memory | The Mac writes over 50 MiB per minute to swap, containers use over 70% of Docker's memory, or processes in an agent's container were killed for lack of it since the last reading |
| Processor | The 5-minute load is over 2 tasks per core |
| Docker | It is not running, or does not answer and nothing above explains it |
| Connection | GitHub or npm cannot be reached |

When there are several, it shows all of them in this order. The limits are first guesses. Change them under `system` in the [settings](../tools/agent-sandbox/dispatcher.config.json), where `"enabled": false` turns everything off.

BranchValet also takes the readings when a job starts, at most once a minute and without making the job wait. They show what is normal on this Mac. Once an hour they include what a cleanup of Docker could free.

## Where you see it

- The issue and the flow (`f`) start with `System failure` and the cause. For a PR test or review, it is in the PR's log and in the error.
- Both lists show a red line at the top for an hour after the last system failure.
- `npm run system` shows the readings now and the last ten failures.

## What is kept

Everything stays in `~/.branch-valet/system`. `failures.jsonl` has one line per failure and `readings.jsonl` the readings of the jobs. Each file is replaced at about 1 MB, and one earlier file is kept. They hold numbers, dates, fixed words, the repository and number of the issue or PR, and the names of the largest programs and containers, also those of other projects. They never hold code, issue texts, output of agents, arguments of programs or keys.

After a failure, BranchValet asks `api.github.com` and `registry.npmjs.org` for an empty answer to check the connection. It sends nothing about the project.

## Not covered

- Preparing the containers before a job, such as building the image. Those errors look as before.
- A discussion that ends with an error inside the agent's own program.
- The model services themselves. When only they fail, the readings find no cause.
