# Does the choice of rule actually matter?

This repo argues that a community should run the counting rule people can
check, and publish what the fair rule would have done beside it. That
argument has an empirical load-bearing assumption: **that the two rules
disagree often enough to be worth computing both.** If they almost always
land in the same place, the whole exercise is ceremony.

Nothing in the main repo tests that. The worked example in the top-level
README — the dog park one — is constructed. It was built to make the point,
which means it cannot be evidence for the point.

So this directory runs both rules over real, published participatory
budgeting elections and measures the answer.

## What it does

1. **`fetch.js`** catalogues every instance published on
   [pabulib.org](https://pabulib.org) and downloads the ones with approval
   ballots. It reads each file's metadata with a 1.5KB HTTP Range request
   first, so it only downloads full files it can actually use — most of the
   corpus is `choose-1`, `cumulative` or `ordinal`, and pulling multi-megabyte
   files to discover that would be rude to a small academic server.
2. **`pb.js`** parses the `.pb` format into exactly the shape `src/tally.js`
   already accepts. No adapter was needed: `project_id`/`cost` and the
   comma-separated `vote` column map straight across.
3. **`mesFast.js`** is the Method of Equal Shares from `src/tally.js`, made
   fast enough to run with its completion step across hundreds of elections.
4. **`run.js`** runs both rules on every usable instance and writes
   `results.csv` and `RESULTS.md`.

## The honesty problem, and how it is handled

**A fast reimplementation of a rule is worthless if it is not the same
rule.** `mesFast.js` uses three optimizations — capacity pruning,
lower-bound ordering with early exit, and a preallocated scratch buffer —
and all three are exact rather than approximate. That claim is not left as
an assertion: `test/mesFast.test.js` asserts byte-identical output against
`src/tally.js` across boundary cases, 300 randomized instances built to
produce frequent exact ties, and real elections from the corpus. It runs in
the **main** test suite, not here, so it cannot be quietly skipped.

If that test ever fails, every number in `RESULTS.md` is void.

**Equal shares is run with its completion step on.** Without it the rule
underspends — it stops when no group can still afford anything alone — and
comparing an underspending rule against one that empties the pot would
manufacture disagreement. Running it fairly is what makes a negative result
possible.

**The headline metric is overlap, not divergence.** Divergence summed over
two exclusive sets can exceed 100% of the budget, which is arithmetically
fine and rhetorically useless. Overlap — the share of budget spent on
projects both rules funded — is bounded, and answers what a resident would
actually ask: how much of this would have happened either way?

**Exclusions are counted and published.** `RESULTS.md` lists why every
excluded instance was excluded. An instance that quietly lost a third of
its approvals to unparseable ids is not a data point.

## Reproducing it

```bash
node analysis/fetch.js      # ~117 MB, 484 approval instances
node analysis/run.js        # resumable; appends to results.jsonl
node analysis/run.js --report   # rebuild csv/summary without recomputing
```

`catalog.json` and `results.csv` are committed so the corpus and the
findings are part of the record. `data/` is not — it is someone else's
data and it is large.

Ties are broken with one fixed seed, published at the top of `run.js`. In a
real round that seed comes from post-close entropy; here it only needs to be
constant and stated, so anyone re-running this gets the same table.

## An unplanned check on the implementation

Several cities publish the outcome they actually funded, in a `selected`
column. That makes the corpus a test of this repo's `mostVotesFirst`, not
just a dataset for it — and the comparison surfaced something real. Where
the implementation funds projects the city didn't, the cause is consistently
the skip-versus-stop difference: standard greedy passes over a project that
no longer fits and keeps walking down the list, while several cities stop
there instead. `src/tally.js` flags that as "a real choice with real
consequences"; it turns out to be a live disagreement between real
municipalities, not a hypothetical. `RESULTS.md` reports the match rate.

## Results

See **[RESULTS.md](RESULTS.md)**.
