# POS Sync for Odoo 18

Install or upgrade `pos_sync` on both instances, central first. Use one database per
instance and one dedicated central POS configuration per local till. The default
role is off. Test with synthetic transactions before enabling live traffic.

## Hostinger

Create a dedicated non-admin internal Odoo user per till in the receiving
company. Generate an API key for that user. Serve the correct database over
HTTPS and forward Authorization to Odoo. Merge this example into the central
Compose override, replacing the service name and sample values as needed.

~~~yaml
services:
  odoo:
    environment:
      POS_SYNC_ROLE: central
      POS_SYNC_DEVICES: >-
        {"6":{"company":1,"config":1,"code":"POS01"}}
~~~

6 is the API user's ID. 1 is the **central** POS configuration ID. Assign
a unique code to each user. Upgrade central before the tills. Central accepts
old queued sales, which lack barcode and payment type information.

Omitting skus allows all eligible POS products in the company and shared
catalogue. An explicit skus list still restricts sales by central SKU. An
empty list allows none. The optional preview only returns listed products.
Products match by internal reference, then barcode. Conflicting identifiers
and ambiguous matches require review.

Payment methods match by exact English name, then case and whitespace
normalized name, then a single compatible cash or bank method. A uniquely
available bank method can receive a differently named wallet payment. Verify
its journal before enabling uploads. Optional payments mappings such as
`"payments":{"Local wallet":"Central wallet"}` override name matching and
disable type fallback for that key. Use one active product per reference,
matching taxes, currency, units and stock locations. The till supplies the
sale price and discount. The receiver recomputes totals with central taxes.
Protect each key as authority to submit sales to its assigned register.

## Local PC

In WSL use `/opt/odoo18`. Put the API key alone in `secrets/pos_sync_key`
outside the repository. Restrict access and ensure the container's Odoo user
can read it. Merge into `compose.override.yaml` alongside `compose.yaml`.

~~~yaml
services:
  odoo:
    environment:
      POS_SYNC_ROLE: till
      POS_SYNC_CONFIG: "3"
      POS_SYNC_URL: "https://odoo.example.com"
    secrets:
      - pos_sync_key
secrets:
  pos_sync_key:
    file: ./secrets/pos_sync_key
~~~

3 is the **local** configuration ID. Use the HTTPS origin without an API path.
Run `docker compose up -d --force-recreate odoo` in each project after configuring
it. Install or upgrade the module in Apps. Enable Odoo cron on the till.

## Upgrading to 18.0.8.0.0

Upgrade the module on the central database first, then on the local database.
This release changes the queue schema. A restart alone is insufficient.
Schedule the upgrade between shifts and pause the uploader during each
database upgrade. Existing sale rows remain sales. Existing open shifts are
not reopened or backfilled. Shifts already linked by a confirmed 18.0.6.0.0
opening can close automatically after both upgrades. Finish any older manual
shift on both sides. Do not close while a database upgrade is outstanding.
No new environment variables or credentials are needed.

## Operating a shift

1. Leave the dedicated central register closed. Open the local register and
   confirm opening cash and notes. The till queues a session_open record using
   the shift UUID. The uploader calls POST /api/sync/v1/open even if there
   are no sales. Hostinger starts the session under the mapped API user at
   receipt time using its native opening control. Currency and cash control
   must agree. The opening balance is the full counted amount, not a cash-in.
   The till can keep selling while disconnected. Sales for this shift wait
   for opening confirmation. An older receiver or any other open session on
   the mapped register leaves the opening pending. Replays return the recorded
   session ID even after closure. Never reuse a register across counters.
2. Make a small anonymous cash sale locally. Both tills must use the same
   three-letter currency code. No exchange rate conversion is performed.
   Once local Odoo accepts it,
   the scheduled action **POS Sync - Upload paid sales** checks every minute,
   sending up to ten events in queue order. An outage or unavailable session
   leaves the first affected sale pending and pauses that batch.
3. Check Point of Sale → Orders on Hostinger. Version 18.0.5.0.0 preserves
   the local receipt number on new sales. Upgrade central first. A newer till
   waits for receipt support before sending a sale with a receipt number.
   The counter code and order UUID remain in the sync record. Older payloads
   without a receipt retain the counter/UUID fallback. Existing orders are
   unchanged. Check the payment and stock transfer.
   Replaying a matching sale returns its existing order ID.
4. Stop sales and ensure all browser orders reached local Odoo. Count the
   drawer and close locally with the actual count and notes. A successful
   local close queues session_close. The uploader waits for the opening and
   every sale and cash movement acknowledgement. POST /api/sync/v1/close reconciles order UUIDs,
   totals, taxes, payment methods, opening cash and expected cash before
   closing the linked central register through Odoo. The original counted
   amount is used, including any cash shortage or overage. Repeated delivery
   returns the same session ID. Check for a sent session_close record.
5. Untracked cash movements, nonzero bank count differences and manual balancing require
   manual reconciliation. Inspect review or blocked pending rows before the
   next shift. Never import local closing journal entries again. The original
   stop time is recorded in the payload. Odoo uses central processing time
   and native posting dates, so delayed shifts can cross accounting periods.

### Cash In/Out

Use the local Odoo Cash In/Out popup during an open shift. Choose a direction,
enter a positive amount and a reason, and confirm once. Each native statement
line queues a cash event in the same transaction. Its UUID derives from the
shift UUID and local statement line ID. Two separate confirmations count as
two movements even when amounts and reasons match.

After opening confirmation, POST /api/sync/v1/cash applies the movement once
through the linked central session. The receipt stores the local UTC timestamp.
Central accounting uses Odoo's processing date. Do not repeat the movement
on Hostinger. Only movements recorded after the upgrade are captured.
Before closing, the receiver verifies individual receipts and statement lines
even when the net movement is zero. Opening differences and automatic
settlement lines do not generate cash events.

Use the local Odoo shell for diagnostics. Queue records have no ordinary user ACL.

~~~python
q = env['pos.sync.stage'].sudo()
q.search_read([('state', '!=', 'sent')], ['kind', 'session_id', 'remote_session_id', 'sale', 'state', 'message', 'remote_order_id'])
~~~

For a manual upload run `q._run_once()` then `env.cr.commit()`. To fetch a
catalogue preview separately use `q._run_once(preview=True)` and commit.
This does not change local products.

Review rows require manual reconciliation. Check the UUID on both systems
before taking action. Do not delete receipts or change UUIDs to force retries.
Existing staged or sent rows from earlier versions are not automatically posted.
There is no backfill of earlier local orders. A closed shift cannot be silently
reassigned. A different incoming shift waits for the previous central session to close.

## Scope and tests

Version 18.0.4.0.0 sends protocol 3 and checks the central bootstrap response
before uploading. A legacy receiver leaves new orders pending. When both
SKU and barcode are blank, only a unique exact English product name with
matching variant attributes is accepted. Selected options such as size
must also match. Duplicate names, currency mismatches, and unsupported
custom options require review. Prefer stable identifiers for live operation.

For a local Docker instance with Odoo cron disabled, a WSL user cron job
can run the upload action for just one database. Run the following every
minute with an absolute path to this checkout and a writable lock file:

~~~sh
flock -n /opt/odoo18/pos-sync.lock /bin/sh /opt/odoo18/custom_addons/pos_sync/run_till.sh zaid
~~~

Use only one scheduler. The script assumes the local container names and
database role below. It respects the scheduled action's active flag.

Use ordinary walk-in sales with untracked products and cash or simple bank
payments. Refunds, invoices, customer-linked sales, fiscal positions, combos,
lot tracking, payment terminals and cash rounding are outside the pilot.
Customer, cashier identity and stock balance synchronization are
outside scope. The central order uses the API user. A sent sale confirms the
native order. A separate sent session_close confirms register closure.

Run Odoo with `-u pos_sync --test-tags /pos_sync --stop-after-init` on an
isolated test database with demo data. Before rollout test a network outage,
reconnection, duplicate delivery, tax differences and session closure with
the actual deployment's modules and journals.
