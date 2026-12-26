Skills are instructions that teach an agent to do one kind of task. This plugin gives your agents their skills, and shows them on the Skills page under **My skills**.

Open a skill to read its instructions and related files. For skills you manage, **Edit** starts a chat with the skill file attached and **Delete** asks for confirmation.

**Browse skills** comes from the Skills marketplace plugin. Turn that plugin off to hide it.

## Which skills an agent gets

bb looks in the project, in your own skills, and in your plugins. When two skills have the same name, the agent gets the first one in that order.

With this plugin off, bb gives agents no skills, not even the ones that teach them the `bb` command. They still use the skills that Claude Code, Codex or another agent finds on its own.

A plugin that provides `AgentSkills` from `@get-bb/plugin/experimental` can choose differently, for example per project. Turn it on with `bb plugin use agent-skills <plugin-id>`.
