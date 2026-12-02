# 20. Slim server FTS index, with each document's filter details held in API memory

Date: 2026-12-01

## Status

Proposed

## Context

Server-side search (ADR 0010) reads the `fts-trigram-index` view: one row per trigram of every
Content document, each carrying a copy of the document's filter details (parent type, status,
publish and expiry dates, language, groups, tags, updated time, title, author), so permission and
visibility filtering needs no document loads. A document with hundreds of trigrams carries those
details hundreds of times. On a copy of production (2,550 documents) the view holds 954,908 rows
in 177 MB, and after the #1978 Steps 1–4 a search still reads about 0.65 MB of rows, most of it
repeated details. Every search also reads every language's rows and drops the ones the user cannot
see or did not ask for.

## Decision

- A new design doc, `fts-content-index`, with two views CouchDB builds together:
  - `trigrams`: key `[trigram, language]`, value the trigram's weight, `_count` reduce. Document
    frequency is read grouped by trigram, so it still counts every language and status.
  - `docs`: one row per document with its revision and the filter details, computed by the same
    expressions the old view used.
- The API holds the `docs` rows in memory (`FtsContentCache`, about 0.5 MB for the production
  copy): loaded once, kept current from the change feed (revision-checked, so an older copy never
  replaces a newer one), cleared and reloaded when the feed drops. Ids it lacks are read from the
  `docs` view.
- A search reads only the languages its filter can keep; a CMS search without a language filter
  reads all of them.
- The permission and visibility filter is unchanged; it now runs on the cached details. Because
  the cache can trail the change feed, each document of the returned page, which is fetched fresh
  from CouchDB anyway, is filtered again before it is returned: its own body must pass, and so
  must the newest revision known for it (the cache may hold a conflicting revision with the same
  number). A stale cache can therefore hide a document briefly but never show one the user may
  not see.
- `fts-trigram-index` stays until the new index has run in production, so a rollback still finds
  it. Removing it, including its design doc in CouchDB, is a follow-up.

## Consequences

- Results are unchanged. On the production copy, against the old index: document frequency equal
  for all 5,289 trigrams; every row of 378 sample trigrams equal; 2,616 search request pairs
  byte-identical (anonymous, app user, super admin, CMS; every filter, exact-word and sorted
  search, pagination across the 150-document blocks, cold and warm caches). In live edits
  (unpublish, group move, expiry, scheduling, language change) the new code hid the document
  immediately; the old one, which reads its view lazily, kept showing it for 100–500 ms.
- Searches got faster: median 68 → 51 ms across all languages, 70 → 36 ms in English, 68 → 31 ms
  in French; 53 → 98 searches/s with 25 concurrent.
- The index is 32 MB instead of 177 MB and built in 17 s on the production copy.
- The API holds one entry per indexed Content document. The first search after a start loads them
  (about 0.5 MB read once).
- Searches read the index with `update: "lazy"`, so until the new index is built they get
  empty or incomplete results. Either deploy the design doc first and switch the code once
  `GET /<db>/_design/fts-content-index/_info` reports `updater_running: false`, or accept
  incomplete search results for the length of the build in a single deploy.
- A new filter field has to be added to the `docs` view, `FtsContentDocValue` and
  `detailsFromDoc` together. A spec runs the design doc's map functions against `detailsFromDoc`
  and against the old view to catch a mismatch.
