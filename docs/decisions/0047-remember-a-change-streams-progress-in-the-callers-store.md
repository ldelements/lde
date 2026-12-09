# 47. Remember a change stream’s progress in the caller’s store

Date: 2026-12-09

## Status

Proposed

Applies [ADR 12 (Bound memory by the unit of work, not the input)](./0012-bound-memory-by-the-unit-of-work-not-the-input.md)
to `@lde/iiif-change-discovery-client`.

## Context

A [IIIF Change Discovery](https://iiif.io/api/discovery/1.0/) stream lists
activities – `Create`, `Update`, `Delete` and a few more – that point at the
resources that changed, without carrying them. Its processing algorithm reads
the stream newest first, from the last page back, and acts on the newest
activity per resource only: since fetching a resource always gets its current
state, older activities for it are redundant.

To skip them, the algorithm keeps `processedItems`, every resource URI it has
acted on. That list grows with the number of distinct resources in the stream,
which ADR 12 rules out. Getty’s AAT stream alone has 375,000 activities for
tens of thousands of concepts.

Skipping is not only an optimisation. A resource that was deleted and later
created again has a `Create` newer than its `Delete`; reading back, a walk that
forgets it acted on the `Create` then applies the older `Delete` and removes a
resource that exists.

The caller already has the information. A harvester stores the resources it
fetches; whatever it stores them in knows which ones it has.

## Decision

The caller’s store remembers what was processed; the walk does not.

- For each page, before yielding its changes, the client asks the caller once,
  as a batch, for the time of the change it last processed for each resource on
  the page. Changes no newer than that are skipped.
- The time compared is the **activity’s** time, which the caller stores with the
  resource – never the caller’s clock. Both sides of the comparison then come
  from the publisher, and clock drift cannot hide an update.
- The previous harvest’s checkpoint only decides where the walk stops paging:
  after the first page that is wholly older than it by more than a minute. Publishers stamp
  activities only roughly – Getty’s can be a second out of order – so a page just
  opened may hold nothing but one activity stamped too early, with newer ones on
  the page before it. Older activities on the pages read go through the same
  check instead of being dropped.

Memory is bounded by one page: the page, the newest change per resource on it,
and the caller’s answer for those resources. A page is publisher-sized, which
ADR 12 would not accept as a bound on its own, so pages are fetched through
`@lde/public-fetch`, which reads at most 20 MiB of one.

## Consequences

- The interface carries one obligation the spec’s algorithm does not: store
  each change’s time before taking the next batch. It is stated in the JSDoc and
  the reference documentation.
- A caller has to remember deletes too, as a time without a resource: a
  resource removed from the stream or moved away still resolves, so an older
  `Add` or `Create` would bring it back.
- Skipping works across the whole stream, not just within a window, at the cost
  of one store lookup per page, and a page read past the checkpoint per walk.
- An interrupted walk leaves the checkpoint as it was. The next walk reads the
  stream again from the top, and the store skips what was already processed, so
  only the pages are fetched twice.
- Rejected: reading the stream forwards, oldest first, and applying every
  activity in order. It needs no memory and is correct by construction, but
  fetches a resource once per activity – about five times per AAT concept – and
  has to walk back from the last page anyway to find where to start.
