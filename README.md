# Civic Budget Demo

One small participatory budget round, run end to end, that a community
could understand, verify and trust — with the honest limits of each of
those three words spelled out rather than glossed.

A sibling of
[civic-lottery-demo](https://github.com/JonathanReiser/civic-lottery-demo),
which solved the *selection* problem: proving a draw wasn't rigged. This
repo takes the same primitives — the hash-chained ledger, the two
independent real-entropy sources — and applies them to a *decision*: a
neighborhood association allocating a discretionary pot across a handful
of proposals.

## Status: working prototype, not a deployed system

Everything here runs for real — real hashing, real entropy from ANU's QRNG
and NIST's beacon, real tamper detection, real arithmetic. What it is
*not*: legally reviewed, accessibility-audited, tested against real
residents' data, or run by any actual body. The residents in `demo.js` are
fictional. Treat this as a demonstration of a protocol and a starting point
for someone building the real thing.

The specific gaps are in "What's real here and what's a stand-in" below,
and the largest of them — the roll — is discussed at length because it is
the one that actually decides whether a process like this is trustworthy.

## The three words, made falsifiable

Slogans until each has a test it can fail:

| | The test |
|---|---|
| **Understand** | A resident with no technical background can recompute the outcome by hand, in about ten minutes, and predict what a changed ballot would do. |
| **Verify** | An outsider with no special access recomputes the result from published data alone, and any tampering is *localized* — the check names the entry that broke. |
| **Trust** | The losing side can check the specific thing they suspected, and there is a named person to take it to when the check fails. |

The first test is the strict one, and it drives most of the design.

## Why the ballots are public

Verifiable *and* secret at the same time is a solved problem. The
solutions — Helios, ElectionGuard and relatives — are systems a small
community can run and cannot understand, and being understood is a hard
requirement here, not a nice-to-have. So this protocol drops secrecy.

The price is real and specific: with public ballots, vote-buying and
pressure from a landlord, a boss or a spouse are all possible. There is no
clever fix. You bound the stakes instead. **This is for a discretionary
pot decided among neighbors. It is not for anything where somebody's
housing, immigration status, job or safety turns on how they voted.**

## Why two rules, and only one of them binding

The binding rule is **most votes first**: count approvals, sort, fund down
the list until the money runs out, skip anything that no longer fits. It
is chosen because a resident can recompute it in a meeting — not because
it is the best rule.

It isn't the best rule. Run the worked example:

```
$5,000. Five proposals. 40 residents — 22 who use the dog park, 18 who don't.
Everyone votes honestly for the things they actually want.

  Dog park benches   $2,000    22 approvals   FUNDED
  Dog park lighting  $1,500    22 approvals   FUNDED
  Dog park fence     $1,500    22 approvals   FUNDED
  Garden tools       $1,500    18 approvals   —
  After-school snacks $1,500   18 approvals   —

55% of the community received 100% of the money.
```

Nobody cheated. The rule was published in advance, the ballots are public,
the arithmetic is correct, and the hash chain will certify every cent of
it. This is what the rule *does*. And if it happens twice running, the 45%
stop showing up, which is the actual failure a process like this exists to
prevent.

So the round also computes the **Method of Equal Shares** over the same
ballots and publishes it beside the binding result, marked non-binding.
Every voter gets an equal slice of the pot; a proposal is funded when its
own supporters can cover it from what they have left. On the same
ballots it funds one dog park item and one of the others — $1,500 to each
group.

Three reasons to publish it rather than adopt it:

1. **It's honest.** The cost of using the simple rule becomes a number on
   the record instead of something nobody computed.
2. **It's free.** Same ballots, one more calculation, verifiable by anyone
   who can verify the first one.
3. **It hands the choice to the community.** After a few rounds there is
   real evidence about whether the two rules actually diverge — and if
   they do, a community can change its own rule for its own reasons,
   rather than having a designer pick the fair-but-inexplicable one for
   them up front.

Equal shares is not the binding rule for a reason you can watch happen:
try explaining it, including the completion step that spends the leftover,
to a room. That difficulty is evidence in the argument, not an
inconvenience to be smoothed over — which is why `completion` is
implemented (leaving it out would misrepresent the rule) and off by
default.

## Does the choice of rule actually matter?

The worked example above is constructed. It was built to make a point,
which means it cannot be evidence for the point — so `analysis/` runs both
rules over **463 real participatory budgeting elections** published on
[pabulib.org](https://pabulib.org): 2.17 million ballots, 15,287 proposals,
five countries. Equal shares is run with its completion step on, so both
rules spend the budget comparably and a negative result was possible.

**The two rules agree on a median of 55% of the budget.** They funded
exactly the same set in 61 of 463 elections — about one in eight. Equal
shares funds a median of 1.4× as many, smaller projects.

So the honest version of the claim is narrower than "the rules pick
different things," and stronger than "this rarely matters": **the choice of
counting rule moves roughly half the money, in most elections, and the two
rules coincide about an eighth of the time.** Divergence also grows with
the size of the election — from 59% overlap in elections under a thousand
ballots down to 49% in those above twenty thousand, where the most money is
at stake.

That is the case for publishing the counterfactual, and it is a measured
one rather than an assumed one. Full distribution, per-country and
per-size breakdowns, exclusions and caveats: **[analysis/RESULTS.md](analysis/RESULTS.md)**.

One more thing the corpus settled. Of the 484 approval elections published,
the rule the city actually used was a greedy variant in essentially all of
them, and the Method of Equal Shares in **two**. The fair rule is not merely
theoretical — but it is also not what communities are choosing, which is
exactly the situation a published counterfactual is for.

## If you already ran a round

Everything below this point is a full protocol — a committed roll, public
ballots, a hash-chained record — for running a round from scratch. Adopting
all of it is a real ask.

If you already ran a participatory budget round with any tool at all, you
don't need any of that to get the argument above onto your own data. **[web/calculator.html](web/calculator.html)**
takes your proposals and ballots as plain CSVs — however messy, whatever
column names — computes both rules locally in your browser, and shows what
each would fund. Nothing you upload leaves the tab; there's no server to
send it to. It's the same `mostVotesFirst`/`equalShares` code as the
protocol below, not a rewritten copy, so the number it gives you is the
number the protocol would give you.

## The protocol

```
0. ROLL     publish a commitment per voter, the count, a challenge
            deadline, and a named person to challenge to
1. COMMIT   publish the roll hash, proposals, costs, pot, rule and
            close time — before a single ballot exists
2. VOTE     each ballot published as cast, with a receipt its voter
            can check against the published record
3. CLOSE    the ballot set frozen and hashed
4. DRAW     real entropy from ANU + NIST, after the close, to seed
            tie-breaks
5. TALLY    binding rule and shadow rule, both recorded
6. VERIFY   anyone replays all of it from the ledger alone
```

Steps 0–1 are `server/setup-round.js`; step 2 runs against `server/server.js`'s
real HTTP API, through the ballot form at `server/ballot.html` or directly;
steps 3–5 are one call to `POST /api/admin/close-and-tally`; step 6 is
`web/verify.html`, unchanged, on whatever the server wrote to disk. See
"Running it" below for the actual commands.

**Why the tie-break entropy comes after the close.** The obvious
alternative — break ties by whichever proposal was listed first — hands a
quiet tiebreaking vote to whoever typed up the ballot paper. Seeding from
entropy nobody controls, drawn after voting ends, means no one can know in
advance which way a tie will fall, while every verifier can still
reproduce it exactly. The draw happens every round whether or not there is
a tie, so the existence of a draw is never itself a signal about the
ballots.

## Where trust actually breaks: the roll

Every check in this repo is conditional on the roll. "The tally correctly
counted the ballots of the people on this list" says nothing about whether
it is the right list. Someone can add fifteen cousins or quietly drop a
building's worth of renters, and the verification will certify the result
to the last cent.

`src/roll.js` does four narrower things, and claims only those:

1. Fixes the roll before ballots are cast, so it can't be adjusted once
   someone sees which way the vote is going.
2. Lets each voter confirm privately that they're on it.
3. Keeps it from being enumerable by outsiders, so publishing the roll
   isn't publishing a list of everyone's name and address.
4. Makes every change between rounds **visible and countable**, rather
   than something you'd have to already suspect in order to look for.

Mechanism: each voter is issued a high-entropy token once, privately; what
gets published is `sha256(voterId : token)`. The voter holds both halves
and can find themselves. An outsider holding the published roll and every
name on the street cannot.

That is better than "trust us, the list is right." It is not a solution.
A human still has to look at the additions and removals and say whether
they're legitimate — which is why `commitRoll()` refuses to publish a roll
without a challenge deadline and a named contact. A roll nobody has time
to contest is a notice, not a safeguard.

## What the verification actually catches

`demo.js` ends by attacking a published ledger four ways:

| Attack | Caught by |
|---|---|
| Quietly flip one ballot | the hash chain |
| Same edit, every hash rebuilt | the ballot set frozen at close |
| Forge a ballot from off the roll, chain rebuilt | the published roll |
| Don't touch the ballots, just write down a nicer outcome | re-running the rule on the ballots |

Only the first is caught by the hash chain. A forger patient enough to
rebuild every hash walks past that immediately — which is why the chain is
the least interesting part of this. What catches the rest is that
verification **re-derives** the answer instead of trusting what was
written down.

## Running it

**The scripted demo** — one full round, no server, real network calls:

```
npm test     # 173 tests, no network
npm run demo # full round against the real ANU + NIST endpoints, writes published-round.json
```

Then open `web/verify.html` in any browser and drop `published-round.json`
on it. No server, no install, no network — it re-derives the entire result
locally and says whether the record holds up.

The demo makes real network calls and does not mock them. If either source
is down, the fallback is labeled as such in the output — the entropy never
quietly wears a label it didn't earn. (ANU returned HTTP 500 for three of
four draws during one run while this was being written; NIST carried the
seed, which is exactly why there are two sources.)

Tie-broken proposals will differ between demo runs, because the seed is
real. That is the feature.

**The real thing, running locally** — an actual server, actual ballots
over HTTP:

```
node server/setup-round.js   # commits a roll + round, prints voter tokens
node server/server.js        # http://localhost:8420
```

Open `http://localhost:8420` for the ballot form, or vote directly:

```
curl -X POST http://localhost:8420/api/vote \
  -H 'Content-Type: application/json' \
  -d '{"voterId":"maple-st-household-01","token":"<their token>","approvals":["benches"]}'
```

Then `curl -X POST http://localhost:8420/api/admin/close-and-tally` to
close voting, draw real entropy, and tally — and drop the resulting
`server/round.json` on `web/verify.html`, same as the scripted demo's
output. It's the same file shape either way, because it's the same
`publish()`.

## What's real here and what's a stand-in

**Real:** the hashing and hash-chaining; the roll commitments and their
non-enumerability; ANU QRNG and NIST beacon entropy, with honest fallback
labeling; both tally rules, including the completion step; every
verification check; the tamper detection, against a re-chained ledger and
not just a naive one.

**A stand-in:**

- **The record is a file, not a public bulletin board.** `src/publish.js`
  writes the whole round to one JSON file and `web/verify.html` checks it
  offline, so "published" now means something a person can be handed. What
  it does not mean is *broadcast*: somebody still has to put that file where
  everyone can get it, and nothing here stops an operator from handing
  different files to different people. A single canonical location — a
  notice board, a website, one transaction per entry on a chain — is the
  next real step. `src/ledger.js` says the same thing in its own header;
  governance-playground demonstrates the real Solidity/Hardhat deployment
  elsewhere in this research program.
- **`server/` runs the real thing, but only on a laptop.** Ballots go
  through real HTTP, get checked by the real `castBallot()`, and are
  durable on disk before the voter is told it worked — proven, not just
  claimed, by `test/server.test.js`'s concurrent-vote test. What it does
  not have: TLS, rate limiting, or any access control on the admin route
  that closes the round. Putting this where strangers can reach it is a
  real, separate decision — see `server/server.js`'s own header.
- **Tokens are printed to a terminal, and to `server/slips.html`, at
  setup time.** `server/PAPER-PATH.md` says to print and delete the file
  and clear the scrollback right after — the same "the operator does not
  keep a copy" property `src/roll.js` argues for, applied to paper — but
  that only holds if someone actually does it. `setup-round.js` printing
  them at all, rather than handing them to a real print queue directly,
  is a demo affordance; so is `demo.js` grouping like-minded voters into
  blocs to keep its own output readable, even though the tally code and
  the server both work one real ballot at a time.
- **No identity verification, no accessibility work, no legal review.**

## Shared with civic-lottery-demo

`src/canonicalJson.js`, `src/quantumRng.js` and `src/nistBeacon.js` are
byte-identical copies from
[civic-lottery-demo](https://github.com/JonathanReiser/civic-lottery-demo),
along with their tests. Copied rather than packaged, deliberately: each
repo should run standalone with no install step.

**`src/ledger.js` has since diverged.** It used to be a byte-identical copy
too; it now hashes through `src/sha256.js` instead of `node:crypto`, so that
the same verification code can run in a browser. Nothing about the hash
chain changed — `sha256.js` is checked against `node:crypto` on every
padding and block boundary — but the file is no longer the same bytes, and
saying otherwise would be exactly the kind of stale claim this repo keeps
having to correct. Treat the lottery repo as upstream for the other three.

## Files

```
src/roll.js          who may vote — commitments, membership, diffs, challenge terms
src/tally.js         both rules over the same ballots, and the comparison
src/budget.js        the six-step protocol and its verification
src/ledger.js        hash-chained append-only log          (shared)
src/canonicalJson.js deterministic serialization for hashing (shared)
src/quantumRng.js    ANU QRNG entropy, honest fallback     (shared)
src/nistBeacon.js    NIST beacon entropy, honest fallback  (shared)
demo.js              one full round, publishes it, then four attacks on it
src/publish.js       write and read the published record
src/sha256.js        one sha256 that runs in Node and in a browser

web/verify.html      the verifier — one file, no server, works offline
web/calculator.html  the counterfactual for an EXISTING PB round — drop
                      in your own CSVs, no protocol adoption required
  template.html          verify.html's markup and styling
  calculator-template.html  calculator.html's
  build.js           inlines src/ into both pages; --check catches drift

server/              the actual protocol, running — real ballots over HTTP
  setup-round.js      operator side: commit a roll + round, print tokens
  server.js           voter side: cast, look up a receipt, close, tally
  ballot.html          the form voters actually use
  slips.js             printable credential slips (setup-round.js calls this)
  PAPER-PATH.md         registration desk + paper-ballot procedure

analysis/            does the choice of rule actually matter? (see analysis/README.md)
  fetch.js           catalogue and download real elections from pabulib.org
  pb.js              parse the .pb format into what tally.js already takes
  mesFast.js         the same equal-shares rule, fast enough for the corpus
  run.js             run both rules over every election; writes RESULTS.md
```

## The argument

A process can be perfectly honest and still hand most of the money to half
the room.

Nothing in this repo is about cheating. Both rules are public, both are
followed exactly, and anyone can recompute either result from the ballots.
That is worth having — but it settles whether the rule was followed, not
whether the rule is any good. Those are separate questions, and only the
first one is arithmetic.

Which is the whole case for running the simple rule and publishing what
the fair one would have done beside it.

## License

ISC
