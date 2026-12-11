---------------------------- MODULE TransferClose ----------------------------
(***************************************************************************)
(* The end of one transfer on the own data channel: chunks with an        *)
(* acknowledgement window, `end`, `done`, and the close of the            *)
(* connection.  A close by either side or by the network drops every      *)
(* message in flight, which is the worst case of `RTCPeerConnection`      *)
(* close and of a lost path.                                              *)
(*                                                                        *)
(* Rule under test: after `done` only the sender closes; the receiver     *)
(* closes only when its idle deadline expires.  `ReceiverClosesAfterDone` *)
(* models the earlier spike, where the receiver left directly after       *)
(* `done`.  `Premature` lets a deadline expire at any time, as with a     *)
(* deadline that is too short; otherwise a deadline expires only when no  *)
(* message can move.                                                      *)
(***************************************************************************)
EXTENDS Naturals, Sequences

CONSTANTS
    N,                       \* chunks in the file
    W,                       \* chunks the sender may send without an acknowledgement
    Failures,                \* the network may close the connection at any time
    Corruption,              \* the receiver's check of `end` may fail
    Premature,               \* deadlines may expire while messages still move
    ReceiverClosesAfterDone  \* the receiver closes in the same step as it sends `done`

VARIABLES
    sPhase,   \* "sending", "waitDone", "succeeded", "failed"
    rPhase,   \* "receiving", "waitClose", "finished"
    rResult,  \* "none", "committed", "rejected"
    sent, acked, got,
    s2r, r2s, \* messages in flight, in order
    conn,     \* "open", "closed"
    closer    \* "none", "sender", "receiver", "network"

vars == <<sPhase, rPhase, rResult, sent, acked, got, s2r, r2s, conn, closer>>

TypeOK ==
    /\ sPhase \in {"sending", "waitDone", "succeeded", "failed"}
    /\ rPhase \in {"receiving", "waitClose", "finished"}
    /\ rResult \in {"none", "committed", "rejected"}
    /\ sent \in 0..N /\ acked \in 0..N /\ got \in 0..N
    /\ conn \in {"open", "closed"}
    /\ closer \in {"none", "sender", "receiver", "network"}

Init ==
    /\ sPhase = "sending" /\ rPhase = "receiving" /\ rResult = "none"
    /\ sent = 0 /\ acked = 0 /\ got = 0
    /\ s2r = <<>> /\ r2s = <<>>
    /\ conn = "open" /\ closer = "none"

Close(who) ==
    /\ conn' = "closed" /\ closer' = who
    /\ s2r' = <<>> /\ r2s' = <<>>

SendChunk ==
    /\ conn = "open" /\ sPhase = "sending"
    /\ sent < N /\ sent - acked < W
    /\ s2r' = Append(s2r, [type |-> "chunk"])
    /\ sent' = sent + 1
    /\ UNCHANGED <<sPhase, rPhase, rResult, acked, got, r2s, conn, closer>>

SendEnd ==
    /\ conn = "open" /\ sPhase = "sending" /\ sent = N
    /\ s2r' = Append(s2r, [type |-> "end"])
    /\ sPhase' = "waitDone"
    /\ UNCHANGED <<rPhase, rResult, sent, acked, got, r2s, conn, closer>>

ReceiveChunk ==
    /\ conn = "open" /\ rPhase = "receiving"
    /\ s2r /= <<>> /\ Head(s2r).type = "chunk"
    /\ s2r' = Tail(s2r)
    /\ got' = got + 1
    /\ r2s' = Append(r2s, [type |-> "ack", n |-> got + 1])
    /\ UNCHANGED <<sPhase, rPhase, rResult, sent, acked, conn, closer>>

ReceiveEnd ==
    /\ conn = "open" /\ rPhase = "receiving"
    /\ s2r /= <<>> /\ Head(s2r).type = "end"
    /\ \E ok \in IF Corruption THEN {TRUE, FALSE} ELSE {TRUE}:
        LET good == ok /\ got = N IN
        /\ rResult' = IF good THEN "committed" ELSE "rejected"
        /\ IF ReceiverClosesAfterDone
              THEN /\ rPhase' = "finished"
                   /\ Close("receiver")
              ELSE /\ rPhase' = "waitClose"
                   /\ s2r' = Tail(s2r)
                   /\ r2s' = Append(r2s, [type |-> "done", ok |-> good])
                   /\ UNCHANGED <<conn, closer>>
    /\ UNCHANGED <<sPhase, sent, acked, got>>

ReceiveAck ==
    /\ conn = "open"
    /\ r2s /= <<>> /\ Head(r2s).type = "ack"
    /\ r2s' = Tail(r2s)
    /\ acked' = Head(r2s).n
    /\ UNCHANGED <<sPhase, rPhase, rResult, sent, got, s2r, conn, closer>>

ReceiveDone ==
    /\ conn = "open" /\ sPhase = "waitDone"
    /\ r2s /= <<>> /\ Head(r2s).type = "done"
    /\ r2s' = Tail(r2s)
    /\ sPhase' = IF Head(r2s).ok THEN "succeeded" ELSE "failed"
    /\ UNCHANGED <<rPhase, rResult, sent, acked, got, s2r, conn, closer>>

Moving == SendChunk \/ SendEnd \/ ReceiveChunk \/ ReceiveEnd \/ ReceiveAck \/ ReceiveDone

Expire == Premature \/ ~ENABLED Moving

SenderClose ==
    /\ conn = "open" /\ sPhase \in {"succeeded", "failed"}
    /\ Close("sender")
    /\ UNCHANGED <<sPhase, rPhase, rResult, sent, acked, got>>

SenderDeadline ==
    /\ conn = "open" /\ sPhase \in {"sending", "waitDone"} /\ Expire
    /\ sPhase' = "failed"
    /\ UNCHANGED <<rPhase, rResult, sent, acked, got, s2r, r2s, conn, closer>>

ReceiverDeadline ==
    /\ conn = "open" /\ rPhase \in {"receiving", "waitClose"} /\ Expire
    /\ rResult' = IF rPhase = "receiving" THEN "rejected" ELSE rResult
    /\ rPhase' = "finished"
    /\ Close("receiver")
    /\ UNCHANGED <<sPhase, sent, acked, got>>

NetworkFailure ==
    /\ Failures /\ conn = "open"
    /\ Close("network")
    /\ UNCHANGED <<sPhase, rPhase, rResult, sent, acked, got>>

SenderSeesClose ==
    /\ conn = "closed" /\ sPhase \in {"sending", "waitDone"}
    /\ sPhase' = "failed"
    /\ UNCHANGED <<rPhase, rResult, sent, acked, got, s2r, r2s, conn, closer>>

ReceiverSeesClose ==
    /\ conn = "closed" /\ rPhase \in {"receiving", "waitClose"}
    /\ rResult' = IF rPhase = "receiving" THEN "rejected" ELSE rResult
    /\ rPhase' = "finished"
    /\ UNCHANGED <<sPhase, sent, acked, got, s2r, r2s, conn, closer>>

Finished == sPhase \in {"succeeded", "failed"} /\ rPhase = "finished" /\ conn = "closed"

Rest == Finished /\ UNCHANGED vars

Next ==
    \/ Moving
    \/ SenderClose \/ SenderDeadline \/ ReceiverDeadline \/ NetworkFailure
    \/ SenderSeesClose \/ ReceiverSeesClose
    \/ Rest

Fairness ==
    /\ WF_vars(Moving)
    /\ WF_vars(SenderClose) /\ WF_vars(SenderDeadline) /\ WF_vars(ReceiverDeadline)
    /\ WF_vars(SenderSeesClose) /\ WF_vars(ReceiverSeesClose)

Spec == Init /\ [][Next]_vars /\ Fairness

(* The sender reports success only for a file the receiver has committed. *)
Agreement == sPhase = "succeeded" => rResult = "committed"

(* The receiver commits only a complete file. *)
Complete == rResult = "committed" => got = N

(* Unacknowledged data, and so the receiver's queue, stays within the window. *)
Window == sent - acked <= W /\ Len(s2r) <= W + 1

(* With deadlines that fire only when nothing moves, the receiver never closes while its `done` is on the way. *)
DoneNotDropped ==
    [][(~Premature /\ conn = "open" /\ closer' = "receiver") =>
        \A i \in 1..Len(r2s): r2s[i].type /= "done"]_vars

(* Without network failure or a short deadline, both sides reach the same verdict. *)
Consistent ==
    (Finished /\ closer /= "network" /\ ~Premature) =>
        (sPhase = "succeeded" <=> rResult = "committed")

(* Both sides always finish, whatever fails. *)
Termination == <>Finished

(* Without failures, corruption or short deadlines, both sides succeed. *)
Success == <>(sPhase = "succeeded" /\ rResult = "committed")

=============================================================================
