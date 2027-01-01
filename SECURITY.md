# Security

## Reporting a flaw

Please don't open a public issue. Use
[a private report](https://github.com/vstadle/breadloom/security/advisories/new) instead: only the maintainer sees it. Say what you
did, what happened, and join the file that causes it, if there is one. BreadLoom is made by one person, in their free time: an
answer may take some days.

Only the version online, which is the one of the `main` branch, is corrected.

## What there is to protect

BreadLoom has no server of its own, no account and no cookie, and sends nothing anywhere. Schematics stay in the browser of whoever
draws them. What comes from elsewhere is:

- **The files that are opened**: schematics (`.json`) and Fritzing parts (`.fzpz`), which somebody else may have made to harm. They must
  not run anything, call another site, reach the other schematics, or stop the application for good.
- **The files that are exported**, which others open: what was in a schematic must not become a script, a link or a wrong connection.
- **The library** in `public/library`, made once from the parts of Fritzing and Adafruit by `tools/build-library.ts`.

A page can only load and run its own files, by a policy that is both written in it (`vite.config.ts`) and sent by the host
(`vercel.json`).
