Find skills on [skills.sh](https://skills.sh). This plugin adds **Browse skills** to the Skills page: search, read what a skill contains and where it comes from, and fork it into a skill of your own.

It also answers `bb skill search`, `bb skill registry` and `bb skill install`.

With this plugin off, bb can't find or install new skills. The skills you already have keep working.

## Use another registry

A plugin that provides `SkillRegistry` from `@get-bb/plugin/experimental` can offer skills from somewhere else. Choose it with `bb plugin use skill-registry <plugin-id>`. It downloads a skill into an empty folder; bb checks the files and installs them, and never replaces a skill you changed.
