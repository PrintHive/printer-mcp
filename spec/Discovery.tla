------------------------- MODULE Discovery -------------------------
EXTENDS Naturals
VARIABLES enabled, offered, preview, used, authorized, writes
vars == <<enabled, offered, preview, used, authorized, writes>>
Init ==
  /\ enabled \in BOOLEAN /\ offered = FALSE
  /\ preview = 0 /\ used = 0 /\ authorized = FALSE /\ writes = 0
Search ==
  /\ offered' \in BOOLEAN /\ preview' = 0
  /\ UNCHANGED <<enabled, used, authorized, writes>>
Preview(i) ==
  /\ enabled /\ offered /\ used = 0
  /\ preview' = i
  /\ UNCHANGED <<enabled, offered, used, authorized, writes>>
Confirm(i) ==
  /\ enabled /\ offered /\ preview = i /\ used = 0
  /\ authorized' = (enabled /\ offered /\ preview = i)
  /\ used' = i /\ writes' = writes + 1 /\ preview' = 0
  /\ UNCHANGED <<enabled, offered>>
Next == Search \/ (\E i \in {1,2}: Preview(i) \/ Confirm(i))
Spec == Init /\ [][Next]_vars
Permission == writes = 0 \/ (enabled /\ authorized)
SingleCommit == writes <= 1
====================================================================
