# Email Worker failure handling

- Forward each verified destination once. Read raw MIME only if at least one destination failed (including no available destination).
- If raw reading or R2 storage fails, log the failure and reject the handler promise, even after partial delivery. Never silently accept mail with an unsaved failed delivery.
- If R2 succeeds but D1 fails, retain the MIME and attempt **one** recovery sidecar write at `<r2_key>.recovery.json`. It contains the original log/item IDs, routing identity, message metadata and individual delivery results. Do not delete the only preserved body.
- After a D1 failure, fully failed delivery rejects the handler promise. Partially delivered mail completes **only** if the MIME and recovery sidecar are durable, avoiding replay of successful forwards. If the sidecar also fails, propagate that failure and log the retained MIME key.
- A D1 logging failure after all forwards succeeded is logged, not propagated: there is no lost delivery to retry.
- No in-handler retries of forwarding, raw reads, R2 writes or D1 batches. A D1 timeout may occur after commit, so replaying the batch could duplicate counters.

## Recovery and limits

`FAILED_INBOX_RECOVERY_REQUIRED` identifies the sidecar key. These objects are not visible in the failed-inbox UI until an operator repairs D1. Before repair, check the sidecar's `logId` and `failedId` against D1: a timed-out batch may already have committed. Restore missing log/inbox rows with the original IDs and R2 key; do not replay successful delivery results or increment an already applied alias counter. Keep both objects until the rows and body link are verified. No automated repair or external-service changes are performed by this Worker.

Rejecting the handler promise exposes the failure upstream, but does **not** guarantee delivery retries or exactly-once delivery. Sender/platform redelivery can duplicate previously successful destinations when preservation failed after partial forwarding. Preserving data is preferred to silently acknowledging that case. `setReject()` is not used for storage outages because it returns a permanent SMTP error.

Platform references:

- [Email Workers API](https://developers.cloudflare.com/email-service/api/route-emails/email-handler/): raw stream/size, forwarding and permanent rejection.
- [Email lifecycle](https://developers.cloudflare.com/email-service/concepts/email-lifecycle/): SMTP soft/hard-bounce retry semantics (not an exactly-once Worker guarantee).
- [D1 batches](https://developers.cloudflare.com/d1/worker-api/d1-database/#batch): transactional batch rollback on statement failure.
- [R2 put](https://developers.cloudflare.com/r2/api/workers/workers-api-reference/#bucket-method-definitions): durable object storage.
