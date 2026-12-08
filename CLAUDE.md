# LA Parcels

- Branches: `dev` is the default branch and `main` will be production (GitHub Pages). Never commit straight to `main`. Commit, push and open PRs only when asked.
- Follow the release flow in `../nyc-311-calls/docs/building-a-311-app.md` (section 1) once the GitHub repo and R2 data bucket are set up.
- Never commit the raw CSV in `Data/`.
- Everything in `public/` goes live on release.
- Copy lives in `src/strings.js` (drafted by Claude on request; Peter edits it); the map's look in `src/config.js`, read at draw time so the dev editor can change it live.
