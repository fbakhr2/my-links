# Faizan Bakhrani: personal site

Static one-page site (HTML + CSS, no build step), deployed on Render from `render.yaml`.

- Content: `index.html`
- Styles and colors: `styles.css` (theme variables at the top; light and dark mode)
- Files: `assets/`
  - `faizan-bakhrani-profile.jpg`: portrait (shows "FB" initials until added)
  - `Faizan-Bakhrani-Resume.pdf`: résumé (the résumé buttons appear automatically once added)

Every push to `main` redeploys on Render.

## Year in motion (`year-in-review/`)

A year-end fitness recap built from a Garmin export, served at `/year-in-review/`. Drop in `Activities.csv` (Garmin Connect → Activities → Export CSV), the account-export zip, or its `…summarizedActivities.json`. Everything is parsed in the browser; nothing is uploaded. Opens with sample data.
