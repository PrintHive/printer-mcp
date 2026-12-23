--------------------------- MODULE Delegation ---------------------------
EXTENDS Naturals
VARIABLES phase, verified, member, administrator, write, issued, active
vars == <<phase, verified, member, administrator, write, issued, active>>
Init == /\ phase = "pending"
        /\ verified = FALSE /\ member = FALSE
        /\ administrator \in BOOLEAN /\ write \in BOOLEAN
        /\ issued = 0 /\ active = FALSE
Verify == /\ phase = "pending" /\ verified' = TRUE /\ member' = TRUE
          /\ UNCHANGED <<phase,administrator,write,issued,active>>
Approve == /\ phase = "pending" /\ verified /\ member /\ (~write \/ administrator)
           /\ phase' = "approved"
           /\ UNCHANGED <<verified,member,administrator,write,issued,active>>
Redeem == /\ phase = "approved"
          /\ phase' = "redeemed" /\ issued' = issued + 1 /\ active' = TRUE
          /\ UNCHANGED <<verified,member,administrator,write>>
Exchange == /\ phase = "redeemed" /\ active' = TRUE
            /\ UNCHANGED <<phase,verified,member,administrator,write,issued>>
RevokeToken == /\ active /\ active' = FALSE
               /\ UNCHANGED <<phase,verified,member,administrator,write,issued>>
Close == /\ phase' = "closed" /\ active' = FALSE
         /\ UNCHANGED <<verified,member,administrator,write,issued>>
MembershipEnds == /\ member /\ phase' = "closed" /\ active' = FALSE
                  /\ member' = FALSE /\ administrator' = FALSE
                  /\ UNCHANGED <<verified,write,issued>>
Next == Verify \/ Approve \/ Redeem \/ Exchange \/ RevokeToken \/ Close \/ MembershipEnds
Spec == Init /\ [][Next]_vars
Authorized == active => (phase = "redeemed" /\ verified /\ member /\ (~write \/ administrator))
Once == issued <= 1
Final == [][phase = "closed" => (phase' = "closed" /\ ~active')]_vars
==========================================================================
