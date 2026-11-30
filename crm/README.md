# FRM: friend relationship manager

A simple app for keeping up with the people in your life. Open `/crm/` on the site (it's not linked from the home page and asks search engines not to index it).

**Main flow:** after you meet or catch up with someone, tap **Log a conversation**. Type their name (new people are created automatically), jot down what you talked about, and add follow-ups with due dates. Optionally note what they **can help with** and what they're **looking for**.

- **Import:** bring in contacts from an iPhone, Mac, Google or Outlook export (.vcf or .csv), or Android's contact picker. Notes, birthdays, company and job title come along; duplicates are combined and people already in FRM are updated, not duplicated.
- **Sort:** after importing, go through people a round at a time (10, 25 or 50). For each, pick the relationship (new friendship, new contact, want to develop, maintain, let it slow down, or don't keep track) and how often to catch up (daily, weekly, monthly, every 3 months, yearly, big life moments only, or no reminders). Progress saves after every person.
- **LinkedIn:** import LinkedIn's data export (the .zip, or Connections.csv plus optional messages.csv). Connections that match people you already have get their LinkedIn profile, job and connection date added; everyone else comes in as **Just a connection** (no reminders, out of the main list unless you search). Review them in rounds, people you've messaged first, and keep a checklist of connections to remove on LinkedIn.
- **Today:** follow-ups due, people you're overdue to check in with (set "Stay in touch" on a person), birthdays, upcoming events, and intro suggestions.
- **People:** search across names, companies, tags and every note you've written.
- **Events:** events you host or attend, who's there, and who there should meet.
- **Intros:** suggested matches (one person's "can help with" matches another's "looking for"), intros you've made, and a ready-to-send intro message.
- **Data:** sign in to sync, back up and restore (JSON), export people (CSV).

## Sync and privacy
Sign in on the **Data** tab with your email (no password; you get a code) and your data syncs across every device you sign in on. Without signing in, data stays only in this browser.

- Data is stored in Supabase in one table, `frm_records`. **Row Level Security** lets each signed-in user read and write only their own rows; signed-out visitors get no access at all.
- The key in `sync.js` is Supabase's *publishable* key. It is designed to be public and grants nothing without a signed-in user. Never put the `service_role` / secret key in this repo.
- Works offline: changes are saved on the device and upload when you're back online.

### One-time Supabase setup
1. **SQL Editor → New query**: paste `supabase-setup.sql` and click **Run**.
2. **Authentication → URL Configuration**: set **Site URL** to `https://faizanbakhrani.onrender.com/crm/` and add the same URL under **Redirect URLs**.
3. **Authentication → Emails**: in both the **Confirm signup** and **Magic Link** templates, add `<p>Your code: {{ .Token }}</p>` so the email includes a code (needed when FRM is installed on a phone's home screen).

## AI assistant access
Claude, ChatGPT or any other bot can read FRM (and, if you allow it, update it) using a key you create on the **Data** tab. Setup and the list of what an assistant can do: [ASSISTANT.md](ASSISTANT.md).

## Files
Plain HTML/CSS/JS, no build step: `index.html`, `app.css`, `app.js` (the app), `sync.js` (sign-in and sync), `import.js` (contact import and sorting), `linkedin.js` (LinkedIn import, review and cleanup), `assistant.js` (assistant keys), `sw.js` (offline cache), `supabase-setup.sql` and `supabase-assistant-setup.sql` (database setup). The assistant server is in `/supabase/functions/frm-agent/`.
