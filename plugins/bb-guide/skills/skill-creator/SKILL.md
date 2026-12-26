---
name: skill-creator
description: "Creates and improves bb skills: their triggers, instructions, references, and scripts. Use when asked to write, fix, shorten, or review a skill, to turn a repeated workflow into one, or when a skill doesn't load when it should or loads when it shouldn't."
---

# Skill creator

A skill gives an agent what it can't work out for itself: product facts, local
conventions, and the mistakes people make. Leave out what a capable agent
already knows, because every line is read each time the skill loads.

User skills live at `~/.bb/skills/<name>/SKILL.md` and project skills at
`.bb/skills/<name>/SKILL.md`. Edit built-in and plugin skills at their source,
not in generated copies.

## Frontmatter

```yaml
---
name: skill-name
description: "Does X and Y. Use when the user asks for Z, or when W happens."
---
```

- `name` matches the directory: lowercase letters, numbers, and single hyphens,
  up to 64 characters.
- `description` is all an agent sees when it decides whether to load the skill.
  Say what it does and when to use it, in the third person, in the words a user
  would use, including the symptom ("a turn failed and is waiting to retry").
  The limit is 1,024 characters, and every thread pays for it, so two or three
  sentences is plenty.
- When a neighboring skill is easily confused with this one, say which to use
  instead.
- Keep metadata and invocation settings you find.

## Body

- Start with what the agent does first: usually the command or steps for the
  common case.
- Put facts under the decision they affect. A paragraph of facts with no heading
  won't be found.
- Match the detail to the risk. Give goals and limits where several ways work,
  and exact steps where order matters or a mistake is costly.
- Give a constraint its reason, so that the agent can apply it to a case you
  didn't list.
- Say what needs the user's approval. Loading a skill doesn't authorize changes
  outside the request.
- Use one term for each thing, and one default rather than a list of options.
- Leave out what goes stale or is easy to look up: flags that `--help` prints,
  screens the agent can't use, and notes on what changed.

## Supporting files

Threads read `SKILL.md` in full, and other files only when they need them.

- Move detail that only some tasks need to `references/`. Link each file from
  `SKILL.md`, and say when to read it. Don't link from one reference to a chain
  of others.
- Give a reference over about 100 lines a table of contents.
- Put repeated, exact work in `scripts/`, and templates in `assets/`.
- Keep it in one file when it is short, or when every task needs all of it.

When a product change adds a fact, put it where it belongs, usually a reference.
Adding each one to the end of `SKILL.md` is how a skill becomes unreadable.

## Check it

1. Read the frontmatter, open every linked file, and run the scripts and
   commands you changed. Look up names, settings, and flags in the source, not
   in the old text.
2. When you shorten a skill, compare it with the old one, and make sure that
   each constraint is still there or was dropped on purpose.
3. List a few requests that should load it and a few near misses that shouldn't.
   Read the description against them.

For a new skill, or a change to what one does, test it in fresh threads as in
[references/evaluation.md](references/evaluation.md). A wording change doesn't
need that. Keep tests away from live outside services.

New threads pick up the change; a running thread may keep the version it started
with. Tell the user what changed and what you didn't test.
