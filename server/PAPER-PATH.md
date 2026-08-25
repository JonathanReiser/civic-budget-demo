# The paper path

Milestone 3: printed credentials, a registration desk, and a way for
someone who won't or can't use a web form to still cast a real ballot in
this protocol — without weakening what the protocol proves.

This is mostly a procedure, not code. The two small pieces of code it
does need — `server/slips.js` (printable credential slips) and this
document's worked reconciliation example — exist to make the procedure
concrete enough to actually run, not to replace the judgment a real
registration desk needs.

## Read this first: the honest tension

`castBallot()` needs a voter's *token* to construct their vote. On the
web path, only the voter ever types it — the operator never sees it,
which is exactly what `src/roll.js` argues an operator should never have.

**In person, that property is harder to keep, and this document does not
pretend otherwise.** Two designs, in order of preference:

1. **Self-service, marking assisted.** The voter fills in a paper ballot
   for their own reference — easier for many people than a touchscreen —
   then approaches a kiosk and enters *their own* token themselves,
   ticking the same boxes on screen. A helper can hold their paper, read
   proposals aloud, steady a shaking hand on the touchscreen — none of
   that requires seeing the token. This is the real default and keeps
   the "operator never sees a token" property intact.

2. **Momentary custody, named as weaker.** For a voter who genuinely
   cannot operate any device, an operator enters the token *in front of
   the voter*, submits immediately, and writes nothing down. This is a
   real, weaker case — a person does see the token, briefly — used only
   when option 1 truly isn't available, and the person running the desk
   should know that's the tradeoff being made, not discover it later.

Neither option changes `src/budget.js` or `src/roll.js`. A paper voter's
ballot is an ordinary ballot the moment it's submitted — same
`castBallot()`, same receipt, same place in the record. There is no
separate "paper ballot" type in the ledger, on purpose: inventing one
would mean inventing a second set of rules for how paper ballots get
checked, and this protocol's whole argument is that there should be one
set of rules everyone can check.

## Before voting opens: credentials

```
node server/setup-round.js
```

writes `server/slips.html` — one printable slip per voter, token grouped
into 8-character blocks (same reason a card number is grouped in fours:
not shorter, just easier for a human to catch a transcription error in
before it becomes a rejected ballot).

1. Print it immediately.
2. Cut along the dashed lines.
3. Count the slips against the roll count `setup-round.js` printed. They
   must match exactly — one slip missing or one extra is the kind of
   discrepancy the roll's challenge window exists to catch, and it needs
   catching now, not after voting opens.
4. **Delete `server/slips.html` and clear the terminal scrollback that
   printed the same tokens.** This is the paper version of "the operator
   does not keep a copy" — the property is procedural, not automatic, and
   it only holds if someone actually does this step.

## At the registration desk

For each voter:

1. Check their identity against whatever the roll's challenge window used
   to build it — a name against a list, an ID against a household
   address, whatever your community actually agreed counts as "on the
   roll." **Nothing in this codebase does this step.** It is the step the
   whole project keeps saying no amount of hashing can replace.
2. Hand them their slip. One slip, one voter, checked off a desk list as
   issued — the desk list stays with the desk, is never typed into the
   ledger, and gets destroyed with the slips after the round, for the
   same reason the tokens themselves don't get kept.
3. If someone says they're not on the list: this is exactly what the
   roll's `challengeContact` is for. Send them there. Do not add them to
   the roll at the desk — a roll editable at the door is a roll the
   commitment step never actually locked in.

## The paper ballot itself

A plain sheet: the proposals (name and cost, same as `ballot.html`
shows), a checkbox per proposal, and a line for the voter's household ID.
**No token field on the paper ballot itself** — keeping the marked
choices physically separate from the credential that would let someone
submit them is good practice even though this protocol's ballots are
public once cast (there's no secrecy property to protect); it reduces the
chance of one lost slip exposing both "who" and "what they picked"
together before either has been recorded anywhere.

## Reconciliation, if choices are transcribed by someone other than the voter

Skip this section entirely for the self-service kiosk path above — a
voter ticking their own boxes on screen has nothing to reconcile.

It matters when a paper ballot's marks get typed in by someone other than
the voter (an accessibility aide relaying selections aloud, for
instance). A human copying marks under pressure at a registration desk
will occasionally mis-transcribe one — that is what this catches.

**Two operators transcribe the same ballot independently, onto a
worksheet — never directly into `/api/vote`.** `castBallot()` is
one-shot: whoever's submission lands first wins, and the second is
rejected as "already voted." Two operators cannot check each other by
both submitting — the reconciliation has to happen before anything
touches the real API.

Worksheet columns: `voter_id`, `operator`, `approvals` (semicolon-joined
proposal ids). Two rows per ballot, one per operator:

```
voter_id                operator    approvals
maple-st-household-07   A. Chen     benches;lighting
maple-st-household-07   R. Diallo   benches;lighting;fence
```

**Every voter_id needs exactly two rows that agree, or it is not ready to
submit.** The example above disagrees — Diallo has `fence`, Chen doesn't.
Resolution: both operators look at the original paper ballot together,
in front of a witness if one's available, and agree on what it actually
says. Whoever was right corrects their row; the other operator's error is
noted (not hidden) on the worksheet for the same reason this project
prints its own tamper attempts in `demo.js` rather than quietly fixing
them — a process that hides its own errors while it's running is not one
anyone should trust when it claims a clean result.

**Only a fully-agreed worksheet gets submitted**, one row per voter, via
the ordinary `/api/vote` call — by script, reading the reconciled sheet,
or by hand, it makes no difference to the record. What lands in the
ledger is indistinguishable from any other ballot: it required a token
either way, and a paper ballot's token still has to reach the submission
step through option 1 or option 2 above, not through the worksheet.

## What this still doesn't solve

Same answer the rest of this repo keeps giving, because it keeps being
true: **the roll.** A registration desk is exactly where a roll gets
manipulated in the real world — someone impersonating a neighbor,
someone waved through without a real check because the line is long. No
code here detects that, and no procedure fully closes it either. What
this document adds is a name for the moment it has to be caught (desk
check-in) and a person to escalate to (`challengeContact`) — not a
guarantee.

## Files

```
server/slips.js       renders the printable slip page (tested, see test/slips.test.js)
server/PAPER-PATH.md  this document
```
