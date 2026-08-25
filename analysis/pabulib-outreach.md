To: pabulib@uj.edu.pl
Subject: An independent analysis across your full approval-ballot corpus

Hi,

I've been using Pabulib to test an argument about participatory budgeting
rules: that "most votes first" (the rule almost every city actually uses)
and the Method of Equal Shares often fund substantially different things,
even when both are computed correctly and honestly on the same ballots.

I ran both rules — with MES's completion step on, so the comparison is
fair — across all 463 approval-ballot instances in your corpus: 2.17
million ballots, five countries. Median overlap between the two rules is
55.5% of budget; they fund the identical set in only 61 of 463 elections.
Full methodology, per-country and per-size breakdowns, and every
exclusion reasoned through:
https://github.com/JonathanReiser/civic-budget-demo/blob/master/analysis/RESULTS.md

As a validation step, I checked my own tally implementation against the
365 elections that publish their actual official outcome. It reproduced
343 exactly. I traced each of the 22 misses to a documented local rule —
Lublin's per-district cap on citywide infrastructure projects, Łódź's
post-hoc budget reallocation, a few Budapest districts where a meaningful
share of ballots were cast on paper and aren't in the published file —
rather than treating them as noise.

Also surfaced a smaller finding I hadn't set out to find: of the 484
approval instances, the declared rule is some greedy variant in nearly
all of them and the Method of Equal Shares in exactly two (both Assen,
Netherlands). If useful context for anyone thinking about MES adoption,
it suggests the practical question isn't just "is it fairer" but "is
anyone actually choosing it."

Code, the analysis pipeline, and an offline verifier for the underlying
protocol are public: https://github.com/JonathanReiser/civic-budget-demo

Happy to be told where the method is wrong — that's the useful outcome
either way. And if there's a better way to route this (an existing
mailing list, a specific person, a venue this belongs in), I'd take the
pointer.

Thanks for building and maintaining the corpus — this analysis doesn't
exist without it.

Jonathan Reiser
github.com/JonathanReiser

---
Sent 2026-08-24 via pabulib@uj.edu.pl (site's listed contact; no named
individual or formal submission process found — see /contact, /citations).
Cite: Faliszewski et al., "Participatory Budgeting: Data, Tools, and
Analysis," IJCAI-2023.
