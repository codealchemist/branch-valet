# Ollama

Ollama works on issues and reviews in its own container, like Claude and Codex. It is off until you choose it. The model runs on this computer, in [Ollama](https://ollama.com). The coding tool in the container is [Pi](https://pi.dev). Nothing of the work goes to a cloud account.

## Add it to a project

1. Install Ollama, start it, and pull a model that can use tools, such as `qwen3.5:4b` or `qwen3-coder`. Coding tools work best with a context of at least 64k tokens.
2. Run `branch-valet setup` in the project and mark **Ollama**. This builds its image and checks that Ollama answers from the container.
3. Close and open the console, if it was open.
4. Put `agent:ollama` and `status:ready` on an issue. Or put `reviewer:ollama` on a pull request.

Ollama on this computer must accept connections from Docker. The default install on a Mac does. The container reaches it as `host.docker.internal` on port 11434, through the same proxy as the other agents. The proxy reaches that host over IPv4, and allows only the list of models and the `/v1/` API. Pi talks to a forwarder on `127.0.0.1`, which sends those paths through the proxy. Cloud models of Ollama, whose names end in `:cloud`, are left out.

There is no account to sign in. Key **6** only checks that Ollama is ready. The models of each level are the ones in the [table](labels.md#model-levels). If a model of that table is not installed, the first local model that Ollama lists takes its place.

## Differences

- **The work stays here.** The proxy of this agent cannot reach the internet, GitHub, or another model host.
- **Reviews** can run commands, for the diff and the browser, like those of Claude. Pi loses its tools to edit files there, but a command can still write in the checkout of the review, which is never published. A read-only discussion has no commands.
- **Usage limits** do not apply. The console shows no percentage, because a local model has no account window.
- **A small model** can miss a step that Claude or Codex would take. Prefer a coding model with a long context for implementation.


In the Issues, Releases or PR console, open **Agents → Ollama** and press **m** for **Default model**. The same shortcut is available inside **Details**. Use the arrow keys or type a model number, then press Enter to save it as your personal standard model across repositories. Press Esc to cancel. New standard-level work in the current console picks up the choice immediately. The New Issues picker can still override it for drafts.
