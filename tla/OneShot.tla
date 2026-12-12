------------------------------- MODULE OneShot -------------------------------
(***************************************************************************)
(* One key serves one transfer: the session level of src/p2p/session.ts   *)
(* and src/p2p/sender.ts.  The data channel itself is TransferClose.tla;  *)
(* here a delivery is one step.                                           *)
(*                                                                        *)
(* The sender locks the first receiver that meets it and answers `busy`   *)
(* to the others.  In `waiting` its offer carries the transfer value `t`; *)
(* in `paused` (after a lost connection during the data) the offer has no *)
(* value, and only a `resume` with `t` continues the data.  When the      *)
(* offered receiver leaves before it answers, the sender makes a new `t`. *)
(* When the sender finishes, it leaves the room and never joins again.    *)
(*                                                                        *)
(* Receivers act freely: each may accept, refuse, resume with any value   *)
(* it has seen, leave, or come back, so a receiver that holds the key but *)
(* does not follow the protocol is covered.  A link opened again after    *)
(* the end is a new receiver in the room, here one of `Receivers`.        *)
(*                                                                        *)
(* Out of scope, by design: a receiver that joins before the sender has   *)
(* typed its message; the receiver gets the link only after that.        *)
(*                                                                        *)
(* Negative controls: `RejoinAfterFinish` lets the finished sender join   *)
(* the room once more; `KeepTransferOnLoss` keeps `t` when the offered    *)
(* receiver leaves.                                                       *)
(***************************************************************************)
EXTENDS Naturals, FiniteSets

CONSTANTS
    Receivers,          \* peers that hold the key
    MaxLoss,            \* how many times the network may close a connection
    RejoinAfterFinish,  \* fault: the finished sender joins the room again, once
    KeepTransferOnLoss  \* fault: the sender keeps `t` after the offered receiver left

None == "none"

VARIABLES
    sPhase,   \* "waiting", "offered", "sending", "paused", "finished"
    sIn,      \* the sender is in the room
    partner,  \* the receiver that the sender's pair lock holds, or None
    t,        \* the current transfer value
    rState,   \* per receiver: "out", "looking", "offered", "accepted", "paused", "committed", "gone"
    link,     \* per receiver: a connection to the sender is open
    known,    \* per receiver: the transfer values it has seen
    served,   \* the receivers that ever got file data
    commits,  \* how many receivers committed a file
    lost,     \* network closes so far
    rejoined  \* the faulty sender has joined again

vars == <<sPhase, sIn, partner, t, rState, link, known, served, commits, lost, rejoined>>

TypeOK ==
    /\ sPhase \in {"waiting", "offered", "sending", "paused", "finished"}
    /\ sIn \in BOOLEAN
    /\ partner \in Receivers \cup {None}
    /\ t \in Nat
    /\ rState \in [Receivers -> {"out", "looking", "offered", "accepted", "paused", "committed", "gone"}]
    /\ link \in [Receivers -> BOOLEAN]
    /\ known \in [Receivers -> SUBSET Nat]
    /\ served \subseteq Receivers
    /\ commits \in Nat
    /\ lost \in 0..MaxLoss
    /\ rejoined \in BOOLEAN

Init ==
    /\ sPhase = "waiting" /\ sIn = TRUE /\ partner = None /\ t = 0
    /\ rState = [r \in Receivers |-> "out"]
    /\ link = [r \in Receivers |-> FALSE]
    /\ known = [r \in Receivers |-> {}]
    /\ served = {} /\ commits = 0 /\ lost = 0 /\ rejoined = FALSE

Present(r) == rState[r] \in {"looking", "offered", "accepted", "paused", "committed"}

(* What a receiver does when its connection to the sender closes. *)
Cut(state) ==
    CASE state = "offered" -> "looking"
      [] state = "accepted" -> "paused"
      [] OTHER -> state

(* The sender ends and leaves the room; every connection closes.  `states` is the receivers' next state before the cut. *)
Finish(states) ==
    /\ sPhase' = "finished" /\ sIn' = FALSE /\ partner' = None
    /\ link' = [r \in Receivers |-> FALSE]
    /\ rState' = [r \in Receivers |-> IF link[r] THEN Cut(states[r]) ELSE states[r]]

(* The sender's side of a closed connection to `r`. *)
Drop(r) ==
    /\ link' = [link EXCEPT ![r] = FALSE]
    /\ IF partner = r
          THEN /\ partner' = None
               /\ sPhase' = CASE sPhase = "offered" -> "waiting"
                              [] sPhase = "sending" -> "paused"
                              [] OTHER -> sPhase
               /\ t' = IF sPhase = "offered" /\ ~KeepTransferOnLoss THEN t + 1 ELSE t
          ELSE UNCHANGED <<partner, sPhase, t>>

Join(r) ==
    /\ rState[r] = "out"
    /\ rState' = [rState EXCEPT ![r] = "looking"]
    /\ UNCHANGED <<sPhase, sIn, partner, t, link, known, served, commits, lost, rejoined>>

(* Both peers are in the room and meet.  A free sender locks `r` and offers; a locked one answers `busy`. *)
Meet(r) ==
    /\ sIn /\ ~link[r] /\ rState[r] \in {"looking", "paused"}
    /\ link' = [link EXCEPT ![r] = TRUE]
    /\ IF partner = None
          THEN /\ partner' = r
               /\ IF sPhase = "waiting"
                     THEN /\ sPhase' = "offered"
                          /\ known' = [known EXCEPT ![r] = @ \cup {t}]
                     ELSE UNCHANGED <<sPhase, known>>
               /\ rState' = IF rState[r] = "looking" THEN [rState EXCEPT ![r] = "offered"] ELSE rState
          ELSE UNCHANGED <<partner, sPhase, known, rState>>
    /\ UNCHANGED <<sIn, t, served, commits, lost, rejoined>>

(* An accept starts the data in `offered`; in `paused` the sender answers with `abort` and the receiver leaves. *)
Accept(r) ==
    /\ link[r] /\ partner = r /\ rState[r] = "offered"
    /\ IF sPhase = "offered"
          THEN /\ sPhase' = "sending" /\ served' = served \cup {r}
               /\ rState' = [rState EXCEPT ![r] = "accepted"]
               /\ UNCHANGED <<link, partner, t>>
          ELSE /\ rState' = [rState EXCEPT ![r] = "gone"]
               /\ Drop(r)
               /\ UNCHANGED served
    /\ UNCHANGED <<sIn, known, commits, lost, rejoined>>

(* A refusal, an abort, or an unexpected message from the locked receiver ends the sender. *)
Refuse(r) ==
    /\ link[r] /\ partner = r /\ rState[r] \in {"offered", "accepted", "paused"}
    /\ Finish([rState EXCEPT ![r] = "gone"])
    /\ UNCHANGED <<t, known, served, commits, lost, rejoined>>

(* A resume continues the data only with the current transfer value; any other value ends the sender. *)
Resume(r, v) ==
    /\ link[r] /\ partner = r /\ sPhase = "paused" /\ v \in known[r]
    /\ rState[r] \in {"offered", "paused"}
    /\ IF v = t
          THEN /\ sPhase' = "sending" /\ served' = served \cup {r}
               /\ rState' = [rState EXCEPT ![r] = "accepted"]
               /\ UNCHANGED <<sIn, partner, link>>
          ELSE /\ Finish([rState EXCEPT ![r] = "gone"])
               /\ UNCHANGED served
    /\ UNCHANGED <<t, known, commits, lost, rejoined>>

(* The data reaches `r`, the hash matches, and the sender finishes and leaves. *)
Deliver(r) ==
    /\ link[r] /\ partner = r /\ sPhase = "sending"
    /\ commits' = commits + 1
    /\ Finish([rState EXCEPT ![r] = "committed"])
    /\ UNCHANGED <<t, known, served, lost, rejoined>>

Loss(r) ==
    /\ link[r] /\ lost < MaxLoss
    /\ lost' = lost + 1
    /\ Drop(r)
    /\ rState' = [rState EXCEPT ![r] = Cut(@)]
    /\ UNCHANGED <<sIn, known, served, commits, rejoined>>

(* The receiver leaves for good: it closed the page, gave up, or finished its linger time. *)
Quit(r) ==
    /\ Present(r)
    /\ rState' = [rState EXCEPT ![r] = "gone"]
    /\ IF link[r] THEN Drop(r) ELSE UNCHANGED <<link, partner, sPhase, t>>
    /\ UNCHANGED <<sIn, known, served, commits, lost, rejoined>>

(* A receiver that got `busy` leaves and joins the room again, and so meets the sender again. *)
Retry(r) ==
    /\ link[r] /\ partner /= r /\ rState[r] \in {"looking", "paused"}
    /\ link' = [link EXCEPT ![r] = FALSE]
    /\ UNCHANGED <<sPhase, sIn, partner, t, rState, known, served, commits, lost, rejoined>>

(* The pause period ends without a valid resume. *)
PauseTimeout ==
    /\ sPhase = "paused"
    /\ Finish(rState)
    /\ UNCHANGED <<t, known, served, commits, lost, rejoined>>

Rejoin ==
    /\ RejoinAfterFinish /\ sPhase = "finished" /\ ~rejoined
    /\ sPhase' = "waiting" /\ sIn' = TRUE /\ t' = t + 1 /\ rejoined' = TRUE
    /\ UNCHANGED <<partner, rState, link, known, served, commits, lost>>

Next ==
    \/ \E r \in Receivers:
        \/ Join(r) \/ Meet(r) \/ Accept(r) \/ Refuse(r) \/ Deliver(r)
        \/ Loss(r) \/ Quit(r) \/ Retry(r)
        \/ \E v \in known[r]: Resume(r, v)
    \/ PauseTimeout \/ Rejoin
    \/ UNCHANGED vars

Fairness ==
    /\ \A r \in Receivers: WF_vars(Meet(r)) /\ WF_vars(Deliver(r)) /\ WF_vars(Quit(r)) /\ WF_vars(Retry(r))
    /\ WF_vars(PauseTimeout)

Spec == Init /\ [][Next]_vars /\ Fairness

(* At most one receiver ever gets file data, also across lost connections and resumes. *)
OneServed == Cardinality(served) <= 1

(* At most one file is committed per key: another copy needs a new link. *)
OneCommit == commits <= 1

(* Only the served receiver commits. *)
CommitServed == \A r \in Receivers: rState[r] = "committed" => r \in served

(* The pair lock: only the locked receiver holds an offer or a running transfer, over an open connection. *)
Exclusive ==
    /\ partner /= None => link[partner]
    /\ \A r \in Receivers: rState[r] \in {"offered", "accepted"} => partner = r

(* A finished sender stays out of the room, and offers nothing more. *)
NoReturn == [][sPhase = "finished" => sPhase' = "finished" /\ ~sIn' /\ known' = known]_vars

(* Every receiver that joins leaves again, and the sender ends up finished or waiting alone. *)
Settles ==
    <>[](/\ \A r \in Receivers: rState[r] \in {"out", "gone"}
         /\ sPhase \in {"waiting", "finished"} /\ partner = None)

(* Reachability check, expected to fail: some behaviour commits a file. *)
NeverCommits == commits = 0

=============================================================================
