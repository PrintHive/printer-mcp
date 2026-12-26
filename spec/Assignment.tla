------------------------- MODULE Assignment -------------------------
EXTENDS Naturals, FiniteSets
\* Two filaments and two trays. Each compatibility edge represents a
\* nonempty tray with matching material and RGB in this inventory snapshot.
Ids == {1,2}
Trays == {"A1","A2"}
VARIABLES compatible, proposed, done, published
vars == <<compatible,proposed,done,published>>
Init ==
  /\ compatible \in SUBSET (Ids \X Trays)
  /\ proposed = {} /\ done = FALSE /\ published = {}
Used == {p[2] : p \in proposed}
Bound == {p[1] : p \in proposed}
Assign(i,t) ==
  /\ ~done /\ i \notin Bound /\ t \notin Used
  /\ <<i,t>> \in compatible
  /\ proposed' = proposed \cup {<<i,t>>}
  /\ UNCHANGED <<compatible,done,published>>
Finish ==
  /\ done' = TRUE
  /\ published' = IF Bound = Ids THEN proposed ELSE {}
  /\ UNCHANGED <<compatible,proposed>>
Next == Finish \/ (\E i \in Ids, t \in Trays : Assign(i,t))
Spec == Init /\ [][Next]_vars
Exact == published \subseteq compatible
Distinct == Cardinality(proposed) = Cardinality(Used)
Atomic == published = {} \/ (done /\ Cardinality(published) = Cardinality(Ids))
======================================================================
