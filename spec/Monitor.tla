--------------------------- MODULE Monitor ---------------------------
EXTENDS Naturals
\* One displayed job, one outstanding read, and one confirmation. "old"
\* means a read overlapped the command epoch. Other aliases are independent.
VARIABLES allowed, stream, frame, read, ticket, phase, same, fresh, sent
vars == <<allowed,stream,frame,read,ticket,phase,same,fresh,sent>>
Init ==
  /\ allowed \in BOOLEAN /\ stream \in BOOLEAN /\ frame = FALSE
  /\ read = "none" /\ ticket = FALSE /\ phase = "idle"
  /\ same = TRUE /\ fresh = TRUE /\ sent = 0
StartRead ==
  /\ read = "none"
  /\ read' = IF phase = "idle" THEN "new" ELSE "old"
  /\ UNCHANGED <<allowed,stream,frame,ticket,phase,same,fresh,sent>>
FinishRead ==
  /\ read # "none" /\ read' = "none" /\ frame' = stream
  /\ ticket' = (ticket \/ (allowed /\ fresh /\ same /\ phase = "idle" /\ read = "new"))
  /\ UNCHANGED <<allowed,stream,phase,same,fresh,sent>>
Request ==
  /\ ticket /\ phase = "idle" /\ fresh
  /\ phase' = "asking" /\ ticket' = FALSE
  /\ read' = IF read = "new" THEN "old" ELSE read
  /\ UNCHANGED <<allowed,stream,frame,same,fresh,sent>>
Decide ==
  /\ phase = "asking"
  /\ phase' \in {"approved","declined"}
  /\ UNCHANGED <<allowed,stream,frame,read,ticket,same,fresh,sent>>
Invalidate ==
  /\ \/ /\ same' = FALSE /\ fresh' = fresh
     \/ /\ fresh' = FALSE /\ same' = same
  /\ UNCHANGED <<allowed,stream,frame,read,ticket,phase,sent>>
Dispatch ==
  /\ phase = "approved" /\ same /\ fresh
  /\ sent' = sent + 1 /\ phase' = "sent"
  /\ UNCHANGED <<allowed,stream,frame,read,ticket,same,fresh>>
Next == StartRead \/ FinishRead \/ Request \/ Decide \/ Invalidate \/ Dispatch
Spec == Init /\ [][Next]_vars
OnlyLocalStream == frame => stream
SingleUse == sent <= 1
NoOverlap == ticket => (allowed /\ phase = "idle")
NoStaleMint == [][(~ticket /\ ticket') => (read = "new" /\ fresh /\ same)]_vars
NoUnconfirmedDispatch == [][sent' > sent => (allowed /\ phase = "approved" /\ same /\ fresh)]_vars
======================================================================
