------------------------------ MODULE Fleet ------------------------------
EXTENDS Naturals, FiniteSets
CONSTANT Devices
VARIABLES vault, saved, changed, pending, delivered, consent, sent, attempts
vars == <<vault, saved, changed, pending, delivered, consent, sent, attempts>>
Init == /\ vault = {} /\ saved = {} /\ changed = {}
        /\ pending = {} /\ delivered = {}
        /\ consent = FALSE /\ sent = FALSE /\ attempts = 0

\* A crash may separate each OS credential operation from the disk write.
WriteKey(d) ==
  /\ d \notin (vault \cup saved \cup pending)
  /\ vault' = vault \cup {d}
  /\ UNCHANGED <<saved, changed, pending, delivered, consent, sent, attempts>>
WriteProfile(d) ==
  /\ d \in vault \ saved
  /\ saved' = saved \cup {d}
  /\ UNCHANGED <<vault, changed, pending, delivered, consent, sent, attempts>>
ChangeAddress(d) ==
  /\ d \in saved
  /\ changed' = changed \cup {d}
  /\ UNCHANGED <<vault,saved,pending,delivered,consent,sent,attempts>>
DeleteKey(d) ==
  /\ d \in vault
  /\ vault' = vault \ {d}
  /\ UNCHANGED <<saved,changed,pending,delivered,consent,sent,attempts>>
Forget(d) ==
  /\ d \in saved \ vault
  /\ saved' = saved \ {d}
  /\ changed' = changed \ {d}
  /\ UNCHANGED <<vault,pending,delivered,consent,sent,attempts>>

\* Begin takes a snapshot. A later removal cannot revoke a running request.
Begin ==
  /\ pending' = saved /\ delivered' = {}
  /\ UNCHANGED <<vault,saved,changed,consent,sent,attempts>>
Read(d) ==
  /\ d \in pending
  /\ pending' = pending \ {d}
  /\ delivered' = IF d \in vault \ changed THEN delivered \cup {d} ELSE delivered
  /\ UNCHANGED <<vault,saved,changed,consent,sent,attempts>>
Toggle ==
  /\ consent' = ~consent
  /\ UNCHANGED <<vault,saved,changed,pending,delivered,sent,attempts>>
Report ==
  /\ consent /\ ~sent /\ pending = {}
  /\ sent' = TRUE /\ attempts' = attempts + 1
  /\ UNCHANGED <<vault,saved,changed,pending,delivered,consent>>
Midnight ==
  /\ sent' = FALSE /\ attempts' = 0
  /\ UNCHANGED <<vault,saved,changed,pending,delivered,consent>>
Next == Begin \/ Toggle \/ Report \/ Midnight \/
        (\E d \in Devices : WriteKey(d) \/ WriteProfile(d) \/ ChangeAddress(d)
                 \/ DeleteKey(d) \/ Forget(d) \/ Read(d))
Spec == Init /\ [][Next]_vars
DailyLimit == attempts <= 1
Disjoint == pending \cap delivered = {}
Access == [][\A d \in delivered' \ delivered : d \in (saved \cap vault) \ changed]_vars
OptIn == [][attempts' > attempts => consent]_vars
=============================================================================
