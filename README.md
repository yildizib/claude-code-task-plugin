# task-tracker

A local-first task tracker for Claude Code. After a plan is agreed, the AI records it as an epic with subtasks and keeps each task's status current while it works. You follow it live in a pane beside the chat: search, filter by status or label, and open any task for its details, links and history.

## Use

- Open the pane with `/gorevler` (it also opens by itself when the project already has tasks).
- Statuses: Oluşturuldu, İşlemde, Engelli, Tamamlandı, İptal.
- Two levels only: an epic (a top-level task with subtasks) and its subtasks. Labels are separate, several per task, each with its own color.
- Issue and PR URLs are plain `links` on a task; the bundled `task-tracking` skill tells the AI how to get them from `gh`. Nothing syncs with GitHub.

Tasks live in `.claude/tasks.json` of the project, so they can be committed or ignored as you like.

## AI tools

`task_create` (a task, or an epic with `subtasks`), `task_update`, `task_list`, `task_label`.

## Develop

Run Claude Code with `--plugin-dir <this folder>`, then `claude plugin validate .` and `claude plugin test .`.
