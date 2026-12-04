# Connecting an AI assistant to FRM

FRM can be read (and, if you allow it, updated) by a personal assistant: Claude, ChatGPT, or any bot or script. The assistant can see who you're overdue to catch up with, spot follow-ups you missed, look people up, suggest introductions, and log conversations you tell it about.

Each assistant gets its own key, created in **FRM → Data → AI assistant access**. Keys are either **read only** or **read and make changes**, can be turned off at any time, and only ever reach your own data. FRM stores only a hash of each key.

## One-time setup (Supabase)

1. **Create the keys table.** In Supabase: **SQL Editor → New query**, paste [`supabase-assistant-setup.sql`](supabase-assistant-setup.sql), click **Run**.
2. **Deploy the server function.** In Supabase: **Edge Functions → Deploy a new function → Via editor**.
   - Name it exactly `frm-agent`.
   - Replace the sample code with the contents of [`supabase/functions/frm-agent/index.ts`](../supabase/functions/frm-agent/index.ts) and click **Deploy**.
   - Open the function's settings and turn **off** "Enforce JWT verification" (also called "Verify JWT"). The FRM key is what protects it.
   - With the Supabase CLI instead: `supabase functions deploy frm-agent --no-verify-jwt`.
3. In FRM, go to **Data → AI assistant access → Check server**. It should say **Server ready**.

## Updating the server

When `supabase/functions/frm-agent/index.ts` changes, deploy it again the same way (paste the new code into the `frm-agent` function and click **Deploy**, or run the CLI command). Keys keep working.

## Connecting an assistant

In FRM: **Data → Connect an assistant**, name it, choose what it may do, then copy what it shows you (only shown once).

- **Claude** (claude.ai): Settings → Connectors → Add custom connector → paste the **Connector URL**.
- **ChatGPT**: add a custom connector (Settings → Apps & Connectors; may need developer mode) → paste the **Connector URL**, no authentication.
- **Any app that supports MCP**: use the Connector URL. It speaks MCP over HTTP (Streamable HTTP, JSON responses).
- **Any other bot or script**: use the plain JSON API below.

Then ask things like: *"Check FRM. Who am I overdue with, and what follow-ups did I miss?"*, *"Before my coffee with Maya, what did we talk about last time?"*, *"Log that I had lunch with Jordan; he's looking for a co-founder. Remind me Friday to send him two names."*

## Plain JSON API (for any bot)

Base: `https://<project>.supabase.co/functions/v1/frm-agent/api`. Send the key as `Authorization: Bearer <key>`.

- `GET /api` lists the tools and their inputs.
- Read tools: `GET /api/<tool>?arg=value` or `POST` with a JSON body.
- Tools that change data need `POST` with a JSON body.
- Errors come back as `{"error": "..."}` with a 4xx status, written to be shown to a person.

```sh
curl -H "Authorization: Bearer $FRM_KEY" https://<project>.supabase.co/functions/v1/frm-agent/api/get_briefing
curl -H "Authorization: Bearer $FRM_KEY" -H "Content-Type: application/json" \
  -d '{"people":["Jordan Ellis"],"notes":"Lunch. Looking for a co-founder.","followups":[{"text":"Send Jordan two names","due":"2026-12-04"}]}' \
  https://<project>.supabase.co/functions/v1/frm-agent/api/log_conversation
```

## Tools

| Tool | Changes data | What it does |
|---|---|---|
| `get_briefing` | no | Overdue and upcoming follow-ups, people past their catch-up rhythm (with what you last talked about), birthdays, events, intro ideas, contacts waiting to be sorted. Start here. |
| `find_people` | no | Search names, companies, notes, tags, can-help-with / looking-for, and conversation notes. Filter by relationship or overdue only. |
| `get_person` | no | Everything about one person: details, notes, conversations, follow-ups, intros, events. |
| `list_followups` | no | Open, overdue, done, or all; optionally for one person. |
| `suggest_intros` | no | Who could help whom, based on "can help with" and "looking for". |
| `log_conversation` | yes | Record a conversation with notes and follow-ups. Adds people not yet in FRM. |
| `add_followup` | yes | Add a follow-up with a due date. |
| `complete_followup` | yes | Mark a follow-up done (or not done). |
| `update_person` | yes | Add a dated note, set relationship or catch-up rhythm, add tags, fill in details, hide or show. |
| `add_person` | yes | Add someone new. |

People can be named by full name, a unique part of it, or `person_id`. Dates are `YYYY-MM-DD`; "today" uses the time zone of the device the key was created on. Relationship types: New friendship, New contact, Want to develop, Maintain, Let it slow down, Just a connection (mostly LinkedIn; never gets reminders). `find_people` can include, exclude or only show connections, and list who's on the "remove on LinkedIn" checklist; `update_person` can add or take someone off that checklist. Catch-up: Daily, Weekly, Every 2 weeks, Monthly, Every 2 months, Every 3 months, Every 6 months, Yearly, Big life moments only, No reminders.

Changes an assistant makes show up in the FRM app on its next sync (within a minute, or right away with **Sync now**).
