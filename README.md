# fatties

A small meal tracker for two people who are losing weight together. Each meal
or snack gets a photo. Claude estimates calories, carbs, protein, fat and
sugar for Singapore food, you adjust the portions, and the app compares what
each person ate with their own daily and weekly targets.

## What it does

- **Log**: tap **Upload meal** and the iPhone offers Take Photo, Photo
  Library or Choose File (several at once is fine), with an optional meal type
  and note ("ate half", "kopi siew dai"). Photos upload straight away and
  Claude estimates them in the background, so you can keep going or close the
  app. Until the server has stored a photo, the phone keeps a copy and retries
  the upload by itself (after 2, 4, 8, 16, 32 seconds, then every minute, and
  as soon as the connection comes back), so a weak signal or a closed app never
  loses it. Each photo waits under **Pending** (uploading, estimating, ready
  to review, or failed with Retry), privately for you, until you save or
  discard it. Reviewing shows the totals and one row per food: drag a slider
  or type grams to change the whole meal's portion, a food's portion, or its
  carbs, protein, fat and sugar. Calories update automatically; portion
  changes preserve corrections proportionally. Reset restores the estimate.
  Photos are kept in private storage while pending and once saved; discarding
  a pending photo deletes it.
- **Track**: one dropdown for Day, Week (Monday–Sunday), Month, and Year,
  previous/next navigation and a date picker. Both partners' history remains
  visible. Daily/monthly charts, averages per logged day, logging coverage,
  previous-period comparisons and plan-day budgets distinguish missing logs
  from zero intake. Targets follow the plan active on each date. Year charts
  show monthly averages per logged day.
- **Plan**: enter current weight, target weight, height, age, sex and how
  often you exercise, then pick a pace (0.25 to 1 kg a week) or a date to reach
  the target by. The app works out daily calories, carbs, protein, fat and
  sugar, and when you will reach the target. You can adjust the numbers, then
  start the plan. It starts that day: Day and Week compare against it from
  then on, and days before it have no target. Starting a new plan later (say,
  with your new weight) keeps the old targets for the days before.
- **Widget**: connect the free Scriptable iPhone app to show your partner's
  newest saved meal, photo, calories and logging time on the Home Screen.
  Tap to open the meal's web page. Fatties remains a web app; there is no
  Fatties native build or Apple Developer subscription. Setup is in the
  Widget tab and [the setup guide](docs/widget-setup.md).

Each account can create/delete only its own meals and change only its own
plan. Your partner's plan and history are read-only, enforced by the API.

How the plan is worked out: maintenance calories from Mifflin-St Jeor at your
exercise level, minus about 7,700 kcal per kg you want to lose each week.
Protein is 1.8 g per kg of target weight, fat about 27 percent of calories,
sugar under 10 percent (WHO), and carbs the rest. Pace is capped at 1 percent
of body weight a week, and calories never go below 1,500 (men) or 1,200
(women). If a target date needs more than that, the plan says so and gives a
realistic date. These are starting points, not medical advice.

Protein is treated as a goal (more is fine). Calories, carbs, fat and sugar
are limits.

## Run it

Needs Python 3.10 or newer.

```bash
python3 -m venv .venv && .venv/bin/pip install -e '.[dev]'
cp .env.example .env    # then put your Anthropic API key in it
.venv/bin/fatties set-password Polar     # asks for the password twice
.venv/bin/fatties set-password Partner
.venv/bin/fatties --port 8000
```

Open http://localhost:8000 and log in with a name from `FATTIES_PEOPLE` and
its password. Set `FATTIES_ANALYZER=fake` to try the app without spending API
credits; it waits four seconds per photo so you can see the Pending list.

## Login

Each person has their own password, set on the server with
`fatties set-password NAME`. Run it again to change a password; that signs
out every phone that logged in with the old one. Passwords are stored as
salted scrypt hashes, never in plain text.

- A login lasts 90 days in an HttpOnly, SameSite=Lax cookie.
- Browser `/api` routes need the cookie, apart from login/logout/session.
  The two dedicated widget read routes instead require a scoped bearer token;
  widget tokens cannot read the rest of the API or modify anything.
- Widget connections expire after 90 days. Logging out, changing your password,
  or disconnecting widgets revokes your connections without affecting your
  partner's. Reconnect from the Widget tab. Tokens are hashed in SQLite and
  stored in Scriptable's Keychain, never embedded in the downloadable script.
- After 10 wrong passwords for a name within 15 minutes, logins for that name
  are refused until the 15 minutes pass.
- The API docs pages (`/docs`, `/openapi.json`) are turned off.

## Put it on the VPS

Phones only allow the camera on HTTPS, and the login cookie is only marked
Secure over HTTPS, so run it behind a reverse proxy with a certificate. With
Caddy and a domain pointing at the VPS:

```
fatties.example.com {
    reverse_proxy 127.0.0.1:8000
}
```

Keep `fatties` on `127.0.0.1` (the default) so only Caddy can reach it.
Uvicorn trusts the proxy headers from 127.0.0.1, so the app sees the request
as HTTPS and sets the cookie as Secure. Then open the address on each phone,
log in, and use "Add to Home Screen".

Run one server worker (the default). Before upgrading an existing installation,
stop the server and back up its SQLite database and existing photo directory.
Startup applies additive schema changes without deleting old meals or plans.
Configure private R2 photo storage using [the setup guide](docs/widget-setup.md).
The default local backend works without Cloudflare credentials for development;
its files are served only through authenticated endpoints, never as public assets.
Cloudflare sign-in is not required for local storage. When ready, use
`fatties migrate-photos-to-r2 --dry-run` and then `fatties migrate-photos-to-r2`
with R2 credentials configured to copy and verify existing photos before switching.

## Settings (`.env`)

| Name | Default | Meaning |
| --- | --- | --- |
| `ANTHROPIC_API_KEY` | none | Claude Console API key |
| `FATTIES_PEOPLE` | `Polar,Partner` | the two names, comma separated |
| `FATTIES_ANALYZER` | `claude` | `claude` or `fake` |
| `FATTIES_MODEL` | `claude-opus-5-5` | any Claude model with vision |
| `FATTIES_EFFORT` | `medium` | `low`, `medium` or `high` |
| `FATTIES_DB` | `data/fatties.db` | SQLite file |
| `FATTIES_TZ` | `Asia/Singapore` | decides which day a meal belongs to |
| `FATTIES_PHOTO_STORAGE` | `local` | private `local` storage or Cloudflare `r2` |
| `FATTIES_PHOTO_DIR` | beside the DB, `photos/` | local image/thumbnail directory |
| `FATTIES_PUBLIC_URL` | request origin | canonical HTTPS origin for widget links |
| `FATTIES_FOODID` | `data/sgfoodid.json` | SG FoodID data file; lookups are off without it |
| `FATTIES_ALERT_COMMAND` | none | command that sends an alert; the text is added as its last argument, e.g. `hermes send --to telegram` |
| `R2_ACCOUNT_ID`, `R2_BUCKET` | none | private Cloudflare R2 destination |
| `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY` | none | bucket-scoped R2 S3 credentials, server only |

`.env` is in `.gitignore`. Never commit a key; this repository is public.

## How the estimate works

Uploads go to `/api/drafts`, which stores the photo first and answers at
once; the estimate runs after the response, in the server process, and the
page polls until it is ready. Each upload carries an id from the phone, so a
retried upload returns the first one's draft instead of making a second.
A restart of the server marks unfinished estimates as failed so they can be
retried.

Each call to Claude gets 120 seconds. A failure that may pass (timeout, rate
limit, overload, network) is retried after 2, 4, 8 and 16 seconds, or later if
the API asks; after five attempts the photo shows as failed with Retry. Every
attempt's time is recorded, and `fatties timings` (add `--days 7` for a shorter
window) prints the median, 90th and 99th percentile and the failures, to check
those numbers against real use.

### When the API key stops working

The server checks that Claude accepts its API key when it starts and every
6 hours, with a free call that lists one model. An estimate that Claude
refuses counts too. While the key is refused:

- the Log page shows "Estimates are paused"; photos still upload and wait
  under Pending, marked as waiting for the key;
- `FATTIES_ALERT_COMMAND` is run once when it breaks, once a day while it stays
  broken, and once when it works again. Without it, the alert only goes to the
  server log.

After you put a new key in `.env` and restart, the startup check sees it work
and the waiting photos are estimated automatically. `fatties check-key` checks
the key by hand; add `--test-alert` to send a test message.

`fatties/analysis.py` sends one Messages API request with the photo as an
image block and a strict JSON schema under `output_config.format`. The prompt
and schema come from the `meal_photo_analysis` workflow in my-harness, with
calories added per item. The app then cleans the answer: negative numbers
become 0, sugar above carbs is capped at carbs, and an item with macros but no
calories gets 4/4/9 calories. Totals are always summed by the app, never taken
from the model. If Claude declines a photo for policy reasons, the request
falls back to another model on the server (`fallbacks: "default"`).

One chicken rice photo on Claude Opus 5.5 at medium effort took about 17
seconds and used about 3,300 input and 1,000 to 1,400 output tokens, roughly
US$0.03 per photo.

### Packaged and chain food

Branded food has published nutrition, so it isn't estimated. For packaged
food and chain menu items (McDonald's, Starbucks, KOI, Old Chang Kee and so
on), Claude copies a nutrition label it can read in the photo, or else
searches the web for the product's own published nutrition: at most 3
searches, located in Singapore. Hawker, kopitiam and home-cooked food is never
searched on the web (see below). Items with published numbers show a "published"
badge and their source on the review screen; the portion slider sets how many
servings were eaten.

A search costs US$0.01, and the pages it reads add about 15,000 input tokens.
A Milo sachet lookup took 12 seconds and cost about US$0.09.

### Hawker and home-style food: SG FoodID

[SG FoodID](https://pphtpc.hpb.gov.sg/web/sgfoodid) is the Health Promotion
Board's database of about 2,700 foods eaten in Singapore, with nutrients per
100 g and typical serving weights: roasted chicken rice (1 plate, 361 g),
laksa, char kway teow, every kopi and teh variant, and so on. When its data
file is present, Claude gets a `lookup_sg_foodid` tool and looks up every
hawker dish, side and drink in one call before estimating. It picks the entry
that matches the photo and scales it to the weight it sees; economy rice is
looked up component by component, since SG FoodID has no entry for the plate.
Items that used an entry show an "SG FoodID" badge and the entry's name. A
dish with no fitting entry is estimated as before.

The lookup runs in the app (`fatties/foodid.py`) and costs no search fee, but
it adds one more round trip to Claude, which resends the photo: roughly 4,000
more input tokens, about US$0.02 and a few seconds per photo.

The data file is not in the repository: its terms of use are HPB's. Put it
at `data/sgfoodid.json` (or set `FATTIES_FOODID`) on the server; without it,
estimates work as before and the server log says lookups are off. The file is
a JSON object whose `foods` list holds entries with `name`, `desc`, `per100`
(`kcal`, `carbs_g`, `protein_g`, `fat_g`, `sugar_g`) and `servings`
(`label`, `grams`). The copy in use was compiled by the MakanLens project
(github.com/MajorPlanet/MakanLens, `data/sgfoodid.json`). It contains
information from SG FoodID accessed on 2026-11-11 from the Health Promotion
Board, provided as is.

## Not done yet

- Someone who knows a name can lock that person out for 15 minutes by
  guessing wrong 10 times. Fine for two people; revisit if it ever happens.
- Accuracy is unmeasured. There is no set of reference meals yet.
- No editing of a saved meal (delete and log it again), no manual entry
  without a photo, and no weight log.
- Old meal logs have no recoverable photo and display a placeholder.
