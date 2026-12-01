# AI tool authorization and owner phone privacy

Implemented locally on 1 December 2026. This is not a deployment or security certification.

## Authorization boundaries

| Entry point | Trusted identity and permitted scope |
| --- | --- |
| Customer phone MCP (`/api/ai/mcp`) | Bridge credential + server-resolved DID binding; customer-only advertised tools, current business checks, existing contact/reference and confirmation rules. Spoken owner claims grant nothing. |
| Dashboard owner session/MCP | Revocation-checked Firebase login, current active user profile with matching owner role and business, matching `business.ownerUid`, active tenant, and enabled Talk to Sophie permission. Feature flags still control tools. |
| Internal invoice MCP | Current matching owner/admin membership and tenant state; owners must still own that business. Existing invoice/quotation tenant checks and action guards remain. |
| Owner phone notification | New-inspection notification and read-only details of that one linked inspection, on the saved owner destination. No general reports, searches, contact details, internal notes or management tools. |
| Legacy owner phone data endpoints | General owner briefing returns 403 `OWNER_SIGN_IN_REQUIRED`. The inspection endpoint requires bridge authentication, current tenant/owner state and a recent matching notification attempt to the current saved owner destination. |

The shared token verifier now checks disabled/suspended/inactive and activation states
on current user/customer profiles and current tenants linked by token, `businessId`
or `registeredBusinessId`. It checks token revocation as before. Missing linked
businesses fail closed. This shared verifier affects other routes that use it too.

AI owner authorization also rejects missing profiles, stale role claims, a user
moved to another business and a change in the business's owner. Keep legitimate
owner/admin profile role and membership data accurate before deployment.

DID and business authorization no longer use the old cross-request 10-second
caches. Data is shared within one customer MCP request, but the next request reads
current state. This adds Firestore reads and can increase lookup latency. Suspension
does not retract information already delivered or instantly disconnect a live session;
subsequent protected requests are denied. In-flight operations still require their
existing transaction and action guards.

## Owner calls: intentional behavior change

Sophie still calls the saved owner number when a new inspection request arrives.
After the intended owner confirms they can speak, she may retrieve the linked
inspection's service/scope, customer name, address, preferred dates, scheduling
status and customer notes. The backend checks the attempt's tenant, DID, saved
owner destination, purpose, current settings, active owner profile, recent timing
and expiry; the requested record must match that attempt. No arbitrary inspection
selector is accepted. Customer contact details, internal notes, images and financial
records are excluded.

This is the user's explicit temporary destination-based exception: it does not
verify who answered or eliminate shared/forwarded-phone risk. Caller ID and verbal
claims do not grant general owner privileges. Other private questions go to signed-in
Talk to Sophie. No OTP/PIN or broad phone-unlock bypass was introduced.
Customer invoice/quotation reminder workflows retain their existing purpose-bound
tools; they do not receive dashboard owner tools.

## Rollout and verification

Deploy Trade and upload the updated bridge package. Deploying Trade first closes
the general briefing endpoint, but the bridge must also be updated so its prompts and
advertised tools agree with the inspection-only phone policy. Restart when no calls
are active. No new environment variables are needed for this privacy change.
Previously added signed-control settings have their own coordinated rollout.

Test with two synthetic tenants:

1. Active owner: Talk to Sophie starts and reads their own activity.
2. Staff, suspended owner, demoted owner, changed profile tenant, missing owner
   profile and replaced business owner: session setup and owner tool execution deny.
3. Suspend/disable the business or change its DID assignment between tool requests:
   the next request must deny or resolve the new binding, never reuse the old binding.
4. Owner notification still arrives. Ask for the linked inspection details: Sophie reads only that request. Ask for
   invoice totals or another inspection: she directs you to signed-in Trade.
5. A customer claiming to be the owner receives no owner management tools.
6. Invoice, quotation and scheduled customer calls still follow their own workflows.

Offline suites use synthetic fixtures. No live Firebase changes, provider calls,
emails, messages or test phone calls were performed during implementation.

Outstanding independent work: scoped bridge-to-Trade credentials, exact approval
snapshots for consequential sends/actions, restart-safe callback reconciliation,
durable quotas, per-business stop controls and operational recording retention.
