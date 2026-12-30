# Nutrition and the body profile

A food diary beside the training log: what you ate, how much energy and protein / fat /
carbohydrate it carried, and how the day stands against a target. It is part of the same
profile as everything else — it works offline, in guest mode and in the phone app, syncs like
a workout, and is in the JSON export.

It is on by default and can be switched off per profile (Settings → **Nutrition**), which hides
the Home card and the screen and keeps the data.

Three parts of it are **optional and off until an admin turns them on**, because each moves
data across a boundary: looking products up online, asking an AI about a photo, and receiving
body data from Apple Health. The diary, the targets and the built-in food list need none of
them.

## Product lookup and Gemini

In the admin dashboard, configure Gemini in AI Coach, enable the Coach and enable
**Advanced → Web research**. With LocalAI as the primary provider, also enable
**Let users choose AI provider** and connect Gemini. The dedicated food search always
uses Gemini and the server's existing route, key, food consent and daily caps. It is
available on the website, installed PWA and paired apps using the server. An unpaired
phone or a phone using its own provider key keeps its usual offline and AI features.
Enable Open Food Facts separately in **Nutrition & Health**. `FOOD_LOOKUP_DISABLED=1`
also disables the two new server lookup modes.

- Type a product or barcode in **Add food → Search with Gemini**. **Check products**
  first checks your saved products and exact Open Food Facts results. If an independent
  search service is configured, Gemini checks excerpts for per-100 g values. A card
  with supporting numbers links to the original page. Review the variant, brand and
  label before saving. A built-in catalogue match takes precedence over an unsupported
  estimate. Estimates are marked. Normal typing does not send anything.
- **Describe in words → Check products with Gemini** applies the same order to a
  comma-separated list. It sends at most six distinct names per batch to each enabled
  service. Each Gemini call counts towards the daily food cap. Review the draft, correct
  quantities and remove unwanted items before adding. Confirmation saves new cards
  in **My products** in the same profile update as the diary. Repeating an exact name
  uses the saved values without a model call. Normal description mode also skips the
  provider when every item matches a saved card.
- **Ask Gemini with Google Search** sends one explicit search to Gemini. It displays
  the answer with its sources and associated search suggestions only for that request.
  Under the response, **Save as my product** opens an editable card using your original
  query or an existing saved product. Enter values from the package as four numbers
  per 100 g in kcal, protein, fat and carbohydrate order. **Look up values independently**
  uses the same query to find a separate candidate for review. Saving updates My products.
  The Google response, URLs and suggestions never populate the card. See [Google Search terms](https://ai.google.dev/gemini-api/terms#grounding-with-google-search).
  The provider may charge for searching. A product photo and the rest of the diary
  are never sent by either lookup mode.

### Optional independent web search for saved cards

Use an existing [SearXNG instance with JSON enabled](https://docs.searxng.org/dev/search_api.html)
by setting `FOOD_SEARXNG_URL` to its base URL in `.env`. Alternatively add the following
settings to `.env` for the bundled Compose profile. Generate a secret with
`openssl rand -hex 32`. If you already use Compose profiles append `food-search`
to the list. Keep the existing reverse proxy override.

```dotenv
COMPOSE_PROFILES=food-search
FOOD_SEARXNG_URL=http://food-search:8080
SEARXNG_SECRET=<paste the generated secret here>
```

Run `docker compose up -d --build`. The optional service publishes no host port.
The bundled instance requests Yandex, Bing and Startpage. Override this list with
`FOOD_SEARXNG_ENGINES` in `.env`. An external instance uses its own defaults unless overridden. Gemini receives only the query,
language and up to six short search excerpts. The API never fetches a model-supplied
URL. The cited page is one of the returned search hits. Matching numbers are not a
guarantee that the product is the right variant. Avoid using the service for private
data. Without SearXNG, the catalogue, Open Food Facts, estimates and the separate
Google reference remain available.

## Logging food

- **The built-in list** — 607 everyday foods with Russian and English names, searchable by
  either ("гречку", "chicken breast"). Values are per 100 g.
- **My products** — anything you add yourself, from a label. Saved once, found by name after.
- **Recent** — the last things you logged, with the weight you used last time.
- **Quick add** — bare numbers, for a restaurant meal you only know the calories of.
- **Favourites** — tap the star beside a food or recipe to pin it in search.
- **Copy meal** — use the copy icon beside a meal, choose a date and a meal slot, then confirm.
  The new entries have their own IDs. Tap a logged item to change its weight, date or meal.
- **Copy the day before** — on an empty day.
- **Water** — record 250 or 500 ml in one tap. Tap the water total to add another amount,
  remove a drink or set a personal goal. Clearing the goal keeps the recorded drinks.
- **Recipes** — weigh each ingredient in grams, then enter the cooked weight and an optional
  portion weight. The cooked weight defaults to the sum of the ingredients. Evaporation or
  added water changes the values per 100 g while the whole dish retains its totals.
- **Analytics** — choose 7, 30 or 365 days ending on the date shown. Each average uses the
  days with data for that metric. A day with only water leaves the food averages unchanged.
  Percentages compare with the target on the selected day. Tap a history row to open it.

Use the microphone beside search or in **Describe in words** to dictate. Depending on the
browser, speech recognition may use an external service. Where recognition is unavailable,
use keyboard dictation. The Coach receives text only after you press Send.

Every logged row keeps its own numbers. Correcting a product later does not rewrite what last
month added up to.

### Where the built-in list comes from

`frontend/src/lib/foods-data.js` is generated by `scripts/build-foods.mjs` from two inputs in
`scripts/food-sources/`:

| File | What | Licence |
|---|---|---|
| `selection.json` | 536 rows of **USDA FoodData Central, SR Legacy (April 2018)**, each with the Russian name, short English name and search aliases written for this project | values: public domain (CC0); names: this project's |
| `supplement.json` | 71 foods that table lacks — tvorog, kefir, pelmeni, borscht … — typical values, hand-authored | this project's; **approximate** |

The archive is pinned by SHA-256; the script fails if the source changes or if a row's USDA
description no longer matches its id. Regenerate with `node scripts/build-foods.mjs`, verify
with `--check`. Ids (`u<fdc id>`, `s-<slug>`) are stable — never renumber one that shipped.

A home-made borscht is whatever went into the pot. The supplement rows are a starting point,
not a measurement.

### Keeping the profile small

The diary is the busiest list in a profile, and the whole profile is sent on every change. So
days older than **90 days are folded into one daily total each** (energy, macros, number of
entries and water in ml) and their individual rows are dropped. Totals, charts and averages are unaffected;
what you can no longer do is open a four-month-old day and see what the entries were.

## Targets

Settings are under the target button on the Nutrition screen.

**My own numbers** — you type kcal and grams; nothing is computed.

**Calculated** — from the body profile (Body screen):

| Step | Formula |
|---|---|
| Resting expenditure | Mifflin–St Jeor (`10·kg + 6.25·cm − 5·age + 5` / `− 161`); Katch–McArdle (`370 + 21.6·lean kg`) when body fat is known |
| Daily expenditure | × activity factor 1.2 / 1.375 / 1.55 / 1.725 / 1.9 |
| Goal | lose 0.25–1 % or gain 0.1–0.5 % of body weight a week, at 7700 kcal per kg |
| Protein | 1.2–2.4 g per kg (default 1.8) |
| Fat | at least 0.7 g per kg, about a quarter of energy |
| Carbohydrate | what is left |

The target **never goes below 1200 kcal (women) / 1500 kcal (men or unspecified)**; when the
arithmetic would, the app says the floor was applied.

**Measured instead of estimated.** Once there are at least 10 fully-logged days and 8 weigh-ins
spread over the last four weeks, expenditure is computed from the diary itself:

```
expenditure = mean daily intake − (weight change per day × 7700)
```

and blended with the formula (half and half; four-fifths measured with 20 logged days and 12
weigh-ins). No watch is involved — wrist devices miss energy expenditure by 30 % and more. With
too little data the app keeps the formula and says so; it does not guess.

**Following your training.** With the switch on, a day you train gets the energy of that
session minus the daily average of your sessions, and a rest day gives it back — at most ±15 %,
moved into carbohydrate. Over a normal week it adds up to the same total. A session is priced
from its logged duration (3 kcal per kg per hour above resting), not from a wearable.

These are estimates for healthy adults. The app says so on the target sheet, and it is not a
substitute for a dietitian.

## Online lookup (Open Food Facts)

Off by default. Admin dashboard → **Nutrition & Health** → *Online food lookup*.
`FOOD_LOOKUP_DISABLED=1` in the environment keeps it off whatever the dashboard says.

When on, a member can type the digits under a barcode, or a product name, and press a button
to look it up. The request goes **from the server**, not from the phone:

- what leaves is the barcode or the search phrase — never who asked;
- the server identifies itself to Open Food Facts with a `User-Agent` naming this instance
  (set a contact address in the dashboard; their terms ask for one);
- answers are cached in `data/off-cache.json` (products 90 days, "not found" 7 days, searches
  24 hours), so most lookups after the first never leave the server;
- the database's own limits (15 product reads, 10 searches a minute per address) are kept
  under for the whole instance, with a smaller limit per member.

Tap the barcode icon to scan EAN or UPC on a package. Scanning fills the search field
and checks saved products locally. You can also type the digits. Use **New product** to
associate an unknown barcode with a manually entered label. Online lookup requires a
separate tap and the admin switch.

Coverage of products sold in Russia is thin — about 17,000 with complete nutrition. A miss is
normal; the app then offers the product form.

Data from Open Food Facts is under the **Open Database License**; the app credits it wherever
it is shown, and the cache is kept in its own file for that reason. A product you save from a
lookup becomes one of your own products, with its source recorded.

## The AI: a photo, a label, a description, "what should I eat?"

Needs the AI Coach to be set up on the instance (see [AI_COACH.md](AI_COACH.md)); nothing here
appears otherwise.

| Entry point | What is sent | What comes back |
|---|---|---|
| **Photo of the meal** | the photo (scaled to 1024 px JPEG) and your caption | a list of foods with weights — a draft |
| **Describe in words** | the text you confirm, up to 1,600 characters | up to 24 editable items across breakfast, lunch, dinner and snacks |
| **Photo of the label** | the photo | per-100 g values, opened in the product form |
| **What should I eat?** → *Ask the AI* | what is left of today's target, the names and per-100 g values of up to 40 favourites, recipes, personal products, frequent foods or staples, and your wish | a few meals with weights |

If a Gemini food request fails because the output schema was refused, openGym retries
once using JSON mode with the same provider and validates the result as usual. If the
description still fails or comes back empty, the app tries to match a short food list
against saved products and the built-in catalogue on the device. It shows the reason,
the original fragments, any unmatched items and the estimated weights. A generic product
can differ from the brand you ate. Tap the pencil to replace it and check the grams before
adding. Cancelling leaves the description unsaved.

The **Only my products and favourites** switch limits suggestions to that list, including
saved recipes. The app checks returned IDs, recalculates portions from the stored product
values and ranks suggestions against remaining macros. Review before adding.

No training log is sent with these requests. The photo is held in the
server's memory for the length of the call and is not written to disk, to the profile, or to
the log (`api/test/food-ai.test.js` asserts that).

Where the instance stores photos (see *Stored photos* below), the draft has a switch, **Save
the photo with this entry**, off by default. Switched on, the phone uploads the picture a
second time, to the photo store — a different route, a different module, and only on that
say-so. The AI lane still writes nothing; `frontend/src/nutrition-ai.keep.test.jsx` holds the
app to "not unless asked".

It has **its own consent** — agreeing to the Coach does not cover it — and its own daily cap
(30 requests per profile by default; dashboard → AI Coach → Advanced).

**Everything it returns is a draft.** A published comparison on standardised photos found
the best models off by about 36 % on energy and 40–70 % on macros, worse for large portions; a
local model will do worse. So the draft sheet says so, every weight is editable, and nothing
is logged until you press Add. Two things improve it a lot:

- a caption ("buckwheat with chicken, plate about 300 g");
- the built-in table: when the model names a food the table has, the table's per-100 g values
  are used instead of the model's, unless the two disagree wildly.

"What should I eat?" always works without any AI: it sizes portions of foods you already eat
to what is left of the target (`frontend/src/lib/food-suggest.js`).

### A local model

Photos need a provider that can be sent pictures: the API providers and any
OpenAI-compatible server (Ollama, LM Studio, vLLM). The subscription CLIs cannot; with them
only *Describe in words* is offered.

With Ollama or LM Studio the vision model is usually a different one from the text model, so
it has its own field: dashboard → AI Coach → Model → **Photos (food diary)**. Press **Test
photo reading** after choosing it — the server shows the model a red square and checks that
it says "red". A model that answers without having seen the picture is the failure this
catches; nothing else can.

Requests are queued and polled rather than awaited, so a slow model does not run into a
proxy's 60-second timeout. `COACH_JOB_TIMEOUT_MS` bounds one request.

## The body profile

Body screen (Home → Nutrition → *Open body profile*, or Settings → **Body profile**):

- sex, year of birth, height, everyday activity — each optional, each used only for the
  energy estimate. "Not set" for sex puts the estimate between the two formulas.
- measurements by date, in centimetres or inches after the profile's unit, charted over time —
  see *Measurements* below.
- progress photos, where the instance stores them — see *Stored photos* below.
- the Apple Health connection — see [HEALTH_SHORTCUT.md](HEALTH_SHORTCUT.md).
- **Share with the Coach** — two switches, off by default. With the Coach's ordinary consent
  it sees neither. Switched on, it receives a *summary*: age (not birth year), sex, height,
  activity, body fat and how each measurement moved; and for nutrition the target and
  two-week averages — never a food name, never a photo. The Coach is told to use this to judge
  recovery and progress, and not to prescribe a diet.

The figure the muscle map is drawn on (Settings → Appearance) is a drawing preference and is
never read as anyone's sex.

## Measurements

Tape sites: waist, abdomen (at the navel), chest, hips, shoulders, neck, upper arm relaxed and
upper arm flexed (left and right), forearm, thigh, calf — plus wrist and ankle behind *More
measurements*, since training barely moves them — and body fat and lean mass. The field names
are the ones upstream's body-measurements work uses; the flexed arm and lean mass are this
fork's additions.

**How to measure.** Every tape field has an (i). It opens the steps for that site — where the
tape goes, in what posture — with the muscles under the tape shaded on the body map, and the
rules that hold everywhere: in the morning before training, tape flat and snug without denting
the skin, twice and averaged, the same spot and side each time, every two weeks or so. The
sites follow the anthropometry manuals (NHANES for the arm, waist and hip; WHO for the waist;
ISAK's definitions for the flexed arm, forearm, chest, neck, thigh and calf). The texts are
`frontend/src/lib/measure-guide.js`.

**A goal** can be set per measurement; it is drawn as a line on the chart.

**Left and right.** Where a site was measured on both sides, the card sets the two latest
readings against each other, and the chart of one side carries the other as a thin grey line.
It is as blunt about this as the tape is: a difference under about 0.7 cm is reported as
"within the error of a tape measure" — nearly everybody is a few millimetres asymmetric, and a
tape cannot show it — and two sides measured more than two weeks apart are not compared at all
(`sidePairs` in `frontend/src/lib/body.js`).

**The trend.** A tape is a blunt instrument for a slow process: the same person measuring the
same arm twice lands about 2.6 mm apart (Ulijaszek & Kerr, 1999), so two single readings must
differ by about 0.7 cm before the difference means anything — while a trained lifter's arm
gains a millimetre or two a month. So the app does not compare the last reading with the one
before; it fits a straight line through the readings of the last six months
(`frontend/src/lib/body-trend.js`) and says:

- the slope per month with its 95 % interval;
- if that interval excludes zero, where a reading some weeks ahead will most likely fall —
  as a **range**, drawn on the chart as a band, never as one number, and never further ahead
  than the readings reach back (twelve weeks at most);
- if a goal lies inside that range, roughly how many weeks away it is.

It refuses, and says what it needs, with fewer than five readings, with readings covering less
than eight weeks, with readings bunched at one end, or when the last one is over 45 days old.
When the line cannot be told apart from flat, it says exactly that.

Beside the trend it shows what bears on muscle size, as plain figures and without multiplying
any of them into the forecast: sets a week for the muscles under the tape — done over the last
four weeks, and what the weekly plan would give — the body-weight trend, and protein per
kilogram where the diary has enough days. For the flexed arm it adds, for scale, what a pooled
set of trials measured (Gentil et al., 2020: about 1.3–1.5 cm in 10–12 weeks for beginners,
about 0.4 cm for trained lifters) — group averages, labelled as such.

What it deliberately does not do: predict a size on a date, or turn "your plan has six more
sets" into centimetres. The published dose-response effects are smaller than the tape's own
error, and a tape measures muscle and fat together.

## Stored photos

**Progress photos** opens the same gallery from Stats, Body and Settings → Data.
Select a pose before adding or taking pictures to keep them in that series. The camera can
overlay an earlier photo. Compare shows two to nine pictures, with a slider for two.

Opening the gallery online imports the signed-in member's previous body photos in batches.
The server verifies the content hash, files each still under its original day and records
a receipt in the member's old photo directory after the profile write succeeds.
Imported photos stay private even with a trainer photo grant. The media quota applies.
Check **Try again** if a file is missing or the server is full. An older client can still
use the legacy album. The old files remain in the server backup for recovery, including
after removing a photo from the new timeline. Resetting the account clears both stores.
The **Export with photos & videos** ZIP includes the imported files.

### Meal photos and the legacy album

The admin enables these under Nutrition & Health → **Stored photos**.

- **Meal photos** in the diary: a camera button on each meal, and the switch on an AI draft
  described above. A meal photo belongs to a day and a meal, not to a diary row, so it survives
  the three-month fold of the diary.

**What happens to a picture.** On the phone it is redrawn at 1600 px (body) or 1280 px (meal)
on its long edge with a 320 px thumbnail, and encoded as WebP where the browser really
produces one, JPEG otherwise. "Really" matters: Safari — every browser on an iPhone — answers
a request for WebP with a PNG and no error, so the app checks the type of what it got back
rather than what it asked for. **iPhones therefore store JPEG.** Redrawing is also what drops
the camera's metadata. The server then takes nothing on trust: it accepts JPEG and WebP by
their own first bytes, refuses anything else (a PNG included), and cuts EXIF, XMP and IPTC out
of whatever arrived — wherever in the file they sit, and with anything a phone appended after
the end of the image (a motion photo, a depth map) dropped — so a photo taken at home does not
carry that home's coordinates into a backup.

**Where it lives.** `./data/photos/<uid>/` — the image files and an `index.json`. Not in the
profile: nothing in `state-<uid>.json` points at a file, so an imported backup cannot leave a
pointer to nothing, and the JSON export from Settings **does not contain photos**.

**Who can see it.** The member, through their own session. Every read is scoped to the caller's
uid: another member's id is a 404, and so is an admin's — there is no route that serves a
member's photo to anyone else, and the dashboard shows a count and a size. But the files are
not encrypted, and whoever can read the server's disk or a backup of `./data` can open them
with any image viewer. The app says so on the card.

**Limits.** 2 MB a photo, 500 MB a member by default (the admin sets it), 120 uploads an hour.
The admin can have meal photos deleted after a number of days (a meal photo for a day already
older than that is refused rather than saved and then removed); body photos are never deleted
by age. A member can delete their photos at any time. If the admin switches the feature off
again, the pictures stay on the server but can no longer be shown — the old originals remain available for server-side recovery. *Reset everything* deletes them with the rest; if
the server cannot be reached at that moment it says the photos are still there. Deleting an
account deletes its directory.

Uploading needs the server at that moment — there is no offline queue. A guest, the demo and
the stand-alone phone app have no stored photos.

## What is stored where

| Data | Where | In a backup of `./data` |
|---|---|---|
| diary, my products, targets, body profile, measurements and their goals, your own reminders | the profile (`state-<uid>.json`) | yes |
| Open Food Facts cache | `off-cache.json` | yes — safe to delete |
| the admin switches | `settings.json` | yes |
| which reminders were sent today | `reminder-log.json` | yes — safe to delete |
| stored photos, where the admin turned them on | `photos/<uid>/` — image files and an index | yes — and the largest part of it |
| Apple Health deliveries and token hashes | `health/<uid>.json`, `health-tokens.json` | yes |
| a photo sent to the AI to be read | nowhere | — |

Nothing in `./data` is encrypted and an admin can read every profile — see
[SECURITY.md](../SECURITY.md). That now includes what somebody eats and what they weigh — and,
where photos are stored, what they look like. An admin has no screen or API route that shows a
member's photos, but an admin with the host has the files.
