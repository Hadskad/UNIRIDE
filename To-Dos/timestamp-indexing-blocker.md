Sequential timestamp indexing needs scale validation
wallet_transactions.createdAt is a monotonically increasing timestamp. Firebase documents an approximate 500 writes/second collection limit when a sequential field is indexed, depending on index configuration. At ten million payments per day the average is only about 116/second, but real payment traffic is bursty and could cross that threshold.
The single-field timestamp index should be exempted if unused, and the remaining composite-index design should be load-tested. Timestamp sharding or a derived per-user activity feed may eventually be required.

In simple terms, every payment gets a createdAt timestamp such as:
- 10:00:00
- 10:00:01
- 10:00:02
Because these values always increase, Firestore stores their index entries beside one another—like forcing every new payment into the same end of a filing cabinet. If too many payments arrive simultaneously, that small area can become overloaded.
The important distinction: this is not a 500-payments-per-second limit for the entire Firestore database. It is a potential hotspot caused by indexing an always-increasing field in one heavily written collection.
At 10 million payments daily:
- Average traffic: about 116 payments per second.
- Actual traffic will not be evenly distributed.
- Rush periods, school closing hours, promotions, or service recovery could produce bursts above 500 payments per second.
If that happens, payments could experience increased latency, throttling, or failed/retried writes—even though the daily average looks safe.
The immediate optimization
If the app never runs a global query such as:
“Give me every wallet transaction in the system ordered by createdAt”

then the automatic single-field index for wallet_transactions.createdAt is unnecessary and should be disabled through a Firestore index exemption.
The timestamp remains stored in every transaction. You simply stop maintaining the unnecessary global lookup structure.
Why composite indexes still require testing
Queries may use composite indexes such as:
driverId + createdAt
studentId + createdAt
status + createdAt
These are less likely to create one global hotspot because transactions are divided by driver, student, or status. However, their real scalability depends on the exact field order and traffic distribution. They should therefore be load-tested at realistic peak traffic—not just the daily average.
Possible future solutions
If transaction volume eventually exceeds the safe design:
- Timestamp sharding divides transactions across several independently writable partitions instead of one global sequence.
- A per-user activity feed stores each user’s recent transactions under that user, spreading writes across millions of users.
- The immutable financial journal remains authoritative, while the activity feed becomes an optimized view for displaying history.
So this blocker does not mean the current system cannot support 10 million daily payments. It means the indexing configuration must be reviewed and peak-load tested before claiming that scale is production-safe.