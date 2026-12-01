# agent-git-side-panes

A Claude Code mod that adds one pane at the right of the chat with three stacked sections:

- **Subagents**: model, effort and context usage (bar, %, tokens) for every subagent launched in the session. The Claude spark shows status: it cycles `✢ ✳ ✶ ✻ ✽` in orange while running, then holds `✻` in green (completed), red (failed) or gray (killed). Rows stay after the subagent finishes; `clear finished` removes them.
- **⎇ Files**: the files Claude changed in this session (via Edit, Write, MultiEdit and NotebookEdit), drawn as a file tree with the git branch and per-file status and `+added −removed` counts. Files changed through Bash or outside Claude are not listed. `clear files` empties the list.
- **⇅ Pull request**: the PR linked to the current branch, with its workflow checks (✓ pass, ✗ fail, ● pending; failures first) and its code review status (approved, commented, changes requested, review required). Refreshed every 10 seconds, after `gh pr …` / `git push` commands, and with the `refresh` buttons.

## Prerequisites

The **Pull request** section reads PR data through the GitHub CLI. Without it the section shows `gh not available / not authenticated.`; the Subagents and Files sections work without it.

- Install [`gh`](https://cli.github.com) (`brew install gh` on macOS) and make sure it is on your `PATH`.
- Authenticate it: `gh auth login`, then check with `gh auth status`.
- The repository needs a GitHub remote, and the current branch needs an open PR (`gh pr view` should work from the repo root).

## Install

Option 1, from the marketplace in this repo:

    /plugin marketplace add leonardoAlonso/claude-plugins
    /plugin install side-panes@leonardo-plugins

Option 2, from a local clone:

    git clone git@github.com:leonardoAlonso/claude-plugins.git
    claude --plugin-dir claude-plugins/agent-git-side-panes

## Use

Run `/side-panes` to open the pane. It docks at the right in a fullscreen terminal of at least 110 columns; below that it is not drawn. The pane also opens by itself at session start from 144 columns.

## Develop

    claude plugin validate agent-git-side-panes
    claude plugin test agent-git-side-panes
