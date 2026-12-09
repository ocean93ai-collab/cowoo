<p align="center">
  <a href="https://cowoo.dev/">
    <img src="./apps/desktop/resources/icons/cowoo-mac.png" width="96" height="96" alt="Cowoo app icon">
  </a>
</p>

<h1 align="center">Cowoo</h1>
<p align="center"><strong>Your AI coding team in one chat.</strong></p>
<p align="center">
  Pronounced <strong>KOH-woo</strong> (/ˈkoʊ.wuː/), inspired by <em>coworker</em>.
  <a href="https://cowoo.dev/cowoo-pronunciation.mp3">🔊 Listen</a>
</p>
<p align="center">
  <a href="https://cowoo.dev/">Download</a> ·
  <a href="#get-started">Get started</a>
</p>

Cowoo brings coding agents like Claude Code and Codex into a shared workspace on your Mac. Give each teammate a role, start a conversation for a task, and review the work alongside the chat. You can start with one coding tool and use it for several roles, or choose a different tool for each teammate.

## What you can do

- **Develop specialists who know your project.** Keep assigning related tasks to the same agent so it builds expertise in that area. A frontend agent can remember your component patterns, design decisions, and common pitfalls and apply them in future threads. Use `/learn` to have it study a specific area or catch up after a refactor.
- **Build a team for your project.** Ask the project Lead to look over your code and suggest roles, or set up your own frontend, backend, and review teammates.
- **Hand work from one teammate to the next.** Use `@` to address a teammate in a task thread. They can hand off the next step with a summary and file links. Open a direct chat when you want to work one-on-one.
- **Review changes beside the conversation.** Open and edit files from a reply, jump to the referenced line, and review Git changes. Preview your app in the built-in browser and point an agent to the element you want changed.
- **Bring earlier conversations along.** Browse supported sessions from Codex, Claude Code, Cursor, and Antigravity, then reference a conversation in a new Cowoo task.
- **Keep parallel changes apart.** Group related repositories in one project and give a task its own Git worktree to keep your main checkout available.
- **Schedule recurring work.** Assign a recurring task to a specific project agent. For example, have your reviewer summarize open pull requests each morning.

## Get started

1. Download Cowoo for your Mac from the [official website](https://cowoo.dev/).
2. Install a supported coding tool and sign in if it requires an account. Cowoo works with Claude Code, Codex, Antigravity, Cursor CLI, OpenCode, and other supported tools. Check what Cowoo detects under **Settings → Agent Engines**.
3. Create a project, link the folders you want to work in, and start with the project Lead or an agent of your choice.

Cowoo keeps project settings, conversation history, and agent memory on your Mac. Your coding tools use their existing sign-ins. Usage statistics are optional and off by default.

## Contributing

Report a bug or suggest an improvement in [GitHub Issues](https://github.com/jas0ncn/cowoo/issues).

To run Cowoo locally, use macOS, Node.js 24 or later, and the pnpm version in `package.json`. Run these commands from the repository root.

```bash
pnpm install
pnpm dev:desktop
```

For development setup, checks, and pull requests, see the [contribution guide](CONTRIBUTING.md).

To build an unsigned Windows x64 installer on Windows, install Node.js 24 or later and the pnpm version in `package.json`, then run `pnpm install` and `pnpm dist:win`. The installer and update metadata are written to `apps/desktop/dist/`. The Windows build workflow also uploads these files as GitHub Actions artifacts; publishing them is a separate step.

## License

Cowoo is released under the [Apache License 2.0](LICENSE). See [NOTICE](NOTICE) for copyright information.

Official releases are available from [cowoo.dev](https://cowoo.dev/). Please identify modified builds as unofficial and use the Cowoo name to credit the original project. Section 6 of the license describes the permitted use of project names and marks.
