# FRM: friend relationship manager

A simple app for keeping up with the people in your life. Open `/crm/` on the site (it's not linked from the home page and asks search engines not to index it).

**Main flow:** after you meet or catch up with someone, tap **Log a conversation**. Type their name (new people are created automatically), jot down what you talked about, and add follow-ups with due dates. Optionally note what they **can help with** and what they're **looking for**.

- **Today:** follow-ups due, people you're overdue to check in with (set "Stay in touch" on a person), birthdays, upcoming events, and intro suggestions.
- **People:** search across names, companies, tags and every note you've written.
- **Events:** events you host or attend, who's there, and who there should meet.
- **Intros:** suggested matches (one person's "can help with" matches another's "looking for"), intros you've made, and a ready-to-send intro message.
- **Data:** back up and restore (JSON), export people (CSV).

## Privacy and storage
All data stays in the browser on the device you use it on (localStorage). Nothing is sent to a server. That means:
- Back up regularly from the **Data** tab (the app reminds you).
- To move between phone and laptop, download a backup on one and restore it on the other.

On a phone, use **Add to Home Screen** so it opens like an app and works offline.

Plain HTML/CSS/JS, no build step: `index.html`, `app.css`, `app.js`, `sw.js` (offline cache).
