Browse the skills.sh registry or open **My skills** to see the skills available to your agents. Registry listings show what a skill contains and where it comes from before you install it.

Open a local skill to read its instructions and related files. For skills you manage, **Edit** starts a chat with the skill file attached and **Delete** asks for confirmation.

This plugin also answers `bb skill search`, `bb skill registry` and `bb skill install`. With it off, bb can't find or install new skills. The skills you already have keep working.

## Use another registry

A plugin that provides `SkillRegistry` from `@get-bb/plugin/experimental` can offer skills from somewhere else. Choose it with `bb plugin use skill-registry <plugin-id>`. It downloads a skill into an empty folder; bb checks the files and installs them, and never replaces a skill you changed.
