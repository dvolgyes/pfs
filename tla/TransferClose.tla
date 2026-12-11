---------------------------- MODULE TransferClose ----------------------------
(***************************************************************************)
(* The end of one transfer on the own data channel: chunks with an        *)
(* acknowledgement window, `end`, `done`, the close of the connection,    *)
(* and `resume` after a lost connection.  A close by either side or by    *)
(* the network drops every message in flight, which is the worst case of *)
(* `RTCPeerConnection` close and of a lost path.                          *)
(*                                                                        *)
(* Rule under test: after `done` only the sender closes; the receiver     *)
(* closes only when its idle deadline expires.  `ReceiverClosesAfterDone` *)
(* models the earlier spike, where the receiver left directly after       *)
(* `done`.  `Premature` lets a deadline expire at any time, as with a     *)
(* deadline that is too short; otherwise a deadline expires only when     *)
(* nothing can move.                                                      *)
(*                                                                        *)
(* Resume: a close before `done` pauses each side.  The receiver's sink   *)
(* finishes the writes it holds, and when both sides are paused they meet *)
(* again on a new connection.  The receiver sends `resume` with the count *)
(* its sink stored, and the sender continues from that count.  A paused   *)
(* side fails when its resume period expires.  `ResumeFromSent` models a  *)
(* sender that continues from its own sent count instead.                 *)
(***************************************************************************)
EXTENDS Naturals, Sequences

CONSTANTS
    N,                       \* chunks in the file
    W,                       \* chunks the sender may send without an acknowledgement
    Losses,                  \* how many times the network may close the connection
    Corruption,              \* the receiver's check of `end` may fail
    Premature,               \* deadlines may expire while messages still move
    ReceiverClosesAfterDone, \* the receiver closes in the same step as it sends `done`
    ResumeFromSent           \* the sender ignores the count in `resume`

VARIABLES
    sPhase,   \* "sending", "waitDone", "paused", "resuming", "succeeded", "failed"
    rPhase,   \* "receiving", "waitClose", "paused", "finished"
    rResult,  \* "none", "committed", "rejected"
    sent, acked,
    held,     \* chunks the receiver took from the channel and its sink has not stored yet
    got,      \* chunks the sink stored
    ordered,  \* each stored chunk was the next one of the source
    s2r, r2s, \* messages in flight, in order
    conn,     \* "open", "closed"
    closer,   \* "none", "sender", "receiver", "network"
    lost      \* network closes so far

vars == <<sPhase, rPhase, rResult, sent, acked, held, got, ordered, s2r, r2s, conn, closer, lost>>

TypeOK ==
    /\ sPhase \in {"sending", "waitDone", "paused", "resuming", "succeeded", "failed"}
    /\ rPhase \in {"receiving", "waitClose", "paused", "finished"}
    /\ rResult \in {"none", "committed", "rejected"}
    /\ sent \in 0..N /\ acked \in 0..N /\ got \in 0..N
    /\ ordered \in BOOLEAN
    /\ conn \in {"open", "closed"}
    /\ closer \in {"none", "sender", "receiver", "network"}
    /\ lost \in 0..Losses

Init ==
    /\ sPhase = "sending" /\ rPhase = "receiving" /\ rResult = "none"
    /\ sent = 0 /\ acked = 0 /\ held = <<>> /\ got = 0 /\ ordered = TRUE
    /\ s2r = <<>> /\ r2s = <<>>
    /\ conn = "open" /\ closer = "none" /\ lost = 0

Close(who) ==
    /\ conn' = "closed" /\ closer' = who
    /\ s2r' = <<>> /\ r2s' = <<>>

SendChunk ==
    /\ conn = "open" /\ sPhase = "sending"
    /\ sent < N /\ sent - acked < W
    /\ s2r' = Append(s2r, [type |-> "chunk", i |-> sent + 1])
    /\ sent' = sent + 1
    /\ UNCHANGED <<sPhase, rPhase, rResult, acked, held, got, ordered, r2s, conn, closer, lost>>

SendEnd ==
    /\ conn = "open" /\ sPhase = "sending" /\ sent = N
    /\ s2r' = Append(s2r, [type |-> "end"])
    /\ sPhase' = "waitDone"
    /\ UNCHANGED <<rPhase, rResult, sent, acked, held, got, ordered, r2s, conn, closer, lost>>

ReceiveChunk ==
    /\ conn = "open" /\ rPhase = "receiving"
    /\ s2r /= <<>> /\ Head(s2r).type = "chunk"
    /\ s2r' = Tail(s2r)
    /\ held' = Append(held, Head(s2r))
    /\ UNCHANGED <<sPhase, rPhase, rResult, sent, acked, got, ordered, r2s, conn, closer, lost>>

(* The sink stores one chunk, also after a close; the acknowledgement goes out only on an open connection. *)
Store ==
    /\ held /= <<>>
    /\ held' = Tail(held)
    /\ got' = got + 1
    /\ ordered' = (ordered /\ Head(held).i = got + 1)
    /\ r2s' = IF conn = "open" THEN Append(r2s, [type |-> "ack", n |-> got + 1]) ELSE r2s
    /\ UNCHANGED <<sPhase, rPhase, rResult, sent, acked, s2r, conn, closer, lost>>

ReceiveEnd ==
    /\ conn = "open" /\ rPhase = "receiving" /\ held = <<>>
    /\ s2r /= <<>> /\ Head(s2r).type = "end"
    /\ \E ok \in IF Corruption THEN {TRUE, FALSE} ELSE {TRUE}:
        LET good == ok /\ got = N /\ ordered IN
        /\ rResult' = IF good THEN "committed" ELSE "rejected"
        /\ IF ReceiverClosesAfterDone
              THEN /\ rPhase' = "finished"
                   /\ Close("receiver")
              ELSE /\ rPhase' = "waitClose"
                   /\ s2r' = Tail(s2r)
                   /\ r2s' = Append(r2s, [type |-> "done", ok |-> good])
                   /\ UNCHANGED <<conn, closer>>
    /\ UNCHANGED <<sPhase, sent, acked, held, got, ordered, lost>>

ReceiveAck ==
    /\ conn = "open"
    /\ r2s /= <<>> /\ Head(r2s).type = "ack"
    /\ r2s' = Tail(r2s)
    /\ acked' = Head(r2s).n
    /\ UNCHANGED <<sPhase, rPhase, rResult, sent, held, got, ordered, s2r, conn, closer, lost>>

ReceiveDone ==
    /\ conn = "open" /\ sPhase = "waitDone"
    /\ r2s /= <<>> /\ Head(r2s).type = "done"
    /\ r2s' = Tail(r2s)
    /\ sPhase' = IF Head(r2s).ok THEN "succeeded" ELSE "failed"
    /\ UNCHANGED <<rPhase, rResult, sent, acked, held, got, ordered, s2r, conn, closer, lost>>

(* The sender refuses a count above what it sent; otherwise the window starts again from the count. *)
ReceiveResume ==
    /\ conn = "open" /\ sPhase = "resuming"
    /\ r2s /= <<>> /\ Head(r2s).type = "resume"
    /\ r2s' = Tail(r2s)
    /\ LET from == IF ResumeFromSent THEN sent ELSE Head(r2s).n IN
        IF Head(r2s).n <= sent
            THEN /\ sPhase' = "sending" /\ sent' = from /\ acked' = from
            ELSE /\ sPhase' = "failed" /\ UNCHANGED <<sent, acked>>
    /\ UNCHANGED <<rPhase, rResult, held, got, ordered, s2r, conn, closer, lost>>

SenderSeesClose ==
    /\ conn = "closed" /\ sPhase \in {"sending", "waitDone", "resuming"}
    /\ sPhase' = "paused"
    /\ UNCHANGED <<rPhase, rResult, sent, acked, held, got, ordered, s2r, r2s, conn, closer, lost>>

(* Before `done` the receiver keeps its stored bytes; after `done` its verdict is final. *)
ReceiverSeesClose ==
    /\ conn = "closed" /\ rPhase \in {"receiving", "waitClose"}
    /\ rPhase' = IF rPhase = "receiving" THEN "paused" ELSE "finished"
    /\ UNCHANGED <<sPhase, rResult, sent, acked, held, got, ordered, s2r, r2s, conn, closer, lost>>

(* The peers meet again once both are paused and the sink holds nothing. *)
Reconnect ==
    /\ conn = "closed" /\ sPhase = "paused" /\ rPhase = "paused" /\ held = <<>>
    /\ conn' = "open" /\ closer' = "none"
    /\ sPhase' = "resuming" /\ rPhase' = "receiving"
    /\ s2r' = <<>> /\ r2s' = <<[type |-> "resume", n |-> got]>>
    /\ UNCHANGED <<rResult, sent, acked, held, got, ordered, lost>>

Moving ==
    \/ SendChunk \/ SendEnd \/ ReceiveChunk \/ Store \/ ReceiveEnd
    \/ ReceiveAck \/ ReceiveDone \/ ReceiveResume
    \/ SenderSeesClose \/ ReceiverSeesClose \/ Reconnect

Expire == Premature \/ ~ENABLED Moving

SenderClose ==
    /\ conn = "open" /\ sPhase \in {"succeeded", "failed"}
    /\ Close("sender")
    /\ UNCHANGED <<sPhase, rPhase, rResult, sent, acked, held, got, ordered, lost>>

SenderDeadline ==
    /\ sPhase \in {"sending", "waitDone", "resuming", "paused"} /\ Expire
    /\ conn = "open" \/ sPhase = "paused"
    /\ sPhase' = "failed"
    /\ UNCHANGED <<rPhase, rResult, sent, acked, held, got, ordered, s2r, r2s, conn, closer, lost>>

ReceiverDeadline ==
    /\ conn = "open" /\ rPhase \in {"receiving", "waitClose"} /\ Expire
    /\ rResult' = IF rPhase = "receiving" THEN "rejected" ELSE rResult
    /\ rPhase' = "finished"
    /\ Close("receiver")
    /\ UNCHANGED <<sPhase, sent, acked, held, got, ordered, lost>>

(* The resume period ends: the receiver deletes its partial file. *)
ReceiverGivesUp ==
    /\ rPhase = "paused" /\ Expire
    /\ rPhase' = "finished" /\ rResult' = "rejected"
    /\ UNCHANGED <<sPhase, sent, acked, held, got, ordered, s2r, r2s, conn, closer, lost>>

NetworkFailure ==
    /\ lost < Losses /\ conn = "open"
    /\ lost' = lost + 1
    /\ Close("network")
    /\ UNCHANGED <<sPhase, rPhase, rResult, sent, acked, held, got, ordered>>

Finished == sPhase \in {"succeeded", "failed"} /\ rPhase = "finished" /\ conn = "closed"

Rest == Finished /\ held = <<>> /\ UNCHANGED vars

Next ==
    \/ Moving
    \/ SenderClose \/ SenderDeadline \/ ReceiverDeadline \/ ReceiverGivesUp \/ NetworkFailure
    \/ Rest

Fairness ==
    /\ WF_vars(Moving)
    /\ WF_vars(SenderClose) /\ WF_vars(SenderDeadline)
    /\ WF_vars(ReceiverDeadline) /\ WF_vars(ReceiverGivesUp)

Spec == Init /\ [][Next]_vars /\ Fairness

(* The sender reports success only for a file the receiver has committed. *)
Agreement == sPhase = "succeeded" => rResult = "committed"

(* The receiver commits only a complete file. *)
Complete == rResult = "committed" => got = N

(* The stored bytes are always a prefix of the source, across every resume. *)
Prefix == ordered

(* Unacknowledged data, and so the receiver's queue, stays within the window. *)
Window == sent - acked <= W /\ Len(s2r) + Len(held) <= W + 1

(* With deadlines that fire only when nothing moves, the receiver never closes while its `done` is on the way. *)
DoneNotDropped ==
    [][(~Premature /\ conn = "open" /\ closer' = "receiver") =>
        \A i \in 1..Len(r2s): r2s[i].type /= "done"]_vars

(* Without network failure or a short deadline, both sides reach the same verdict. *)
Consistent ==
    (Finished /\ lost = 0 /\ ~Premature) =>
        (sPhase = "succeeded" <=> rResult = "committed")

(* Both sides always finish, whatever fails. *)
Termination == <>Finished

(* Without failures, corruption or short deadlines, both sides succeed. *)
Success == <>(sPhase = "succeeded" /\ rResult = "committed")

(* Lost connections without corruption or short deadlines still give the receiver the complete file. *)
Resumed == <>(rResult = "committed")

=============================================================================
