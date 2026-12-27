------------------------- MODULE Catalog -------------------------
EXTENDS Naturals, FiniteSets
\* Two callers of the same query, one shared provider request.
VARIABLES waiting, active, results, failures
vars == <<waiting,active,results,failures>>
Callers == {1,2}
Init == waiting = {} /\ active = 0 /\ results = {} /\ failures = {}
Request(i) ==
  /\ i \notin waiting
  /\ waiting' = waiting \cup {i}
  /\ active' = IF waiting = {} THEN active+1 ELSE active
  /\ results' = results \ {i} /\ failures' = failures \ {i}
Resolve(ok) ==
  /\ active > 0
  /\ active' = active-1 /\ waiting' = {}
  /\ results' = IF ok THEN results \cup waiting ELSE results
  /\ failures' = IF ok THEN failures ELSE failures \cup waiting
Next == (\E i \in Callers: Request(i)) \/ (\E ok \in BOOLEAN: Resolve(ok))
Spec == Init /\ [][Next]_vars
Coalesced == active <= 1
Released == (active = 0) = (waiting = {})
NoFalseMiss == results \cap failures = {}
==================================================================
