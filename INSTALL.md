# Quick Install Prompt

Paste the following prompt to your coding agent (Codex, Claude, or any agent with shell access) to install this skill:

---

Install this Agent Skill for me.

Skill page: https://github.com/Darcrandex/local-web-search
Source URL: https://github.com/Darcrandex/local-web-search
Skill name: local-web-search
Creator: Darcrandex
Preferred install command: git clone https://github.com/Darcrandex/local-web-search.git ~/.codex/skills/local-web-search

Requirements after cloning: npm install -g playwright && npx playwright install chromium
If Playwright is already installed (globally or in the project), skip the install and just verify Chromium is present.

Please review SKILL.md plus the companion files in scripts/, references/, and agents/, and explain anything risky before installing.

If shell commands are available, prefer the install command above. If you install manually, copy the complete skill directory that contains SKILL.md, including scripts/search.js, references/example-output.json, agents/openai.yaml, README.md, and LICENSE. Preserve the relative folder structure. Do not install SKILL.md alone. After installing, verify the target skills folder contains SKILL.md and all companion files needed by this skill, and confirm node scripts/search.js runs without a "Cannot find playwright" error.
