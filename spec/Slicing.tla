-------------------------- MODULE Slicing --------------------------
EXTENDS Naturals
\* One user request. A new user request is outside this instance.
Providers == {"local","cloudslice","slicelab"}
VARIABLES choice, phase, revision, approved, scope, valid, attempts, target, artifact
vars == <<choice,phase,revision,approved,scope,valid,attempts,target,artifact>>
Init ==
  /\ choice \in Providers /\ phase = "select"
  /\ revision = 0 /\ approved = FALSE /\ scope \in Providers
  /\ valid \in BOOLEAN /\ attempts = 0 /\ target = "none" /\ artifact = FALSE
Review ==
  /\ phase = "select" /\ phase' = "reviewed"
  /\ approved' \in BOOLEAN
  /\ UNCHANGED <<choice,revision,scope,valid,attempts,target,artifact>>
Edit ==
  /\ phase = "reviewed" /\ choice = "local" /\ revision' = 1
  /\ UNCHANGED <<choice,phase,approved,scope,valid,attempts,target,artifact>>
Submit ==
  /\ phase = "reviewed" /\ valid /\ scope = choice
  /\ IF choice = "local" THEN revision = 0 ELSE approved
  /\ attempts' = attempts + 1 /\ target' = choice /\ phase' = "submitted"
  /\ UNCHANGED <<choice,revision,approved,scope,valid,artifact>>
Observe ==
  /\ phase \in {"submitted","unknown"}
  /\ phase' \in {"completed","unknown","failed","cancelled"}
  /\ UNCHANGED <<choice,revision,approved,scope,valid,attempts,target,artifact>>
Publish ==
  /\ phase = "completed" /\ choice = "local" /\ artifact' = TRUE
  /\ UNCHANGED <<choice,phase,revision,approved,scope,valid,attempts,target>>
\* Terminal observations and rejected requests may be queried again.
Next == Review \/ Edit \/ Submit \/ Observe \/ Publish \/ UNCHANGED vars
Spec == Init /\ [][Next]_vars
NoSilentFallback == attempts > 0 => (target = choice /\ scope = choice)
Reviewed == attempts > 0 => (valid /\ IF choice = "local" THEN revision = 0 ELSE approved)
NoAutomaticRetry == attempts <= 1
LocalOutput == artifact => (target = "local" /\ phase = "completed")
====================================================================
