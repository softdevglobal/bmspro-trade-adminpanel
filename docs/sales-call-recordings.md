# Sales call history and recordings

Sales → Recordings & responses lists dialled Sales plans and their saved call results.
Open lead shows the full existing timeline and follow-up controls. A call being answered
does not create a customer response: the UI shows “No response recorded” until a result is saved.

Recording access reuses Trade's Yeastar credentials, trunk allowlist, token cache,
short-lived download grants and streamed audio proxy. No PBX secret or filename is
accepted from the browser. Only authenticated Trade super admins can use the Sales API.

## Deploy together

- Trade: `components/trade-sales-board.tsx`, `components/sales/call-history.tsx`,
  `app/api/sales/recordings/route.ts`, `lib/sales/recordings.ts`, `lib/ai/calls/recordings.ts`.
- Command Center: `src/modules/sales/service.ts`, `src/routes/sales/trade-sales.routes.ts`.
- Existing server bridge `/home/dev/bmspro-voice-bridge-main`:
  `src/agents/sales/trade/outbound.mjs`, `src/server/bridge.mjs`.

Restart Command Center and Voice Bridge after deployment. No new SQL or Firestore
schema is required. Trade must have the same Yeastar API recording settings used by
the owner dashboard: `YEASTAR_PBX_URL`, `YEASTAR_RECORDING_CLIENT_ID`,
`YEASTAR_RECORDING_CLIENT_SECRET`, `YEASTAR_RECORDING_TRUNKS`.
Yeastar must actually record outbound calls on the configured trunk.

The bridge saves the Sales call's answer/media start and end times, caller ID and dial
prefix in its private receipt file. Command Center verifies lead/plan/call identity before
returning timing to Trade. Trade matches outbound answered CDRs by destination, caller
ID, allowed trunk, answer time (2 seconds) and talk duration (3 seconds), following the
owner dashboard's conservative matching approach. Missing or ambiguous matches are
unavailable; never fall back to extension 2000 or phone number alone.

This is CDR correlation, not an exact shared Yeastar call-ID link. Old calls without timing
cannot be recovered automatically. Completed recording timing is retained for 90 days
in bridge receipts; preserve that state file when deploying. Loading a recording is manual
to avoid querying Yeastar for every history row. Download grants expire in 10 minutes;
audio is fetched only after a successful match and authenticated request.

## Acceptance check

1. Place one approved Sales test call after deployment; answer and speak before hanging up.
2. Refresh Sales history; confirm its saved response (or explicitly missing response).
3. Load recording after Yeastar finishes processing; play and download it.
4. Verify a business receptionist call does not appear in Sales history.
5. Verify a business owner account cannot access `/api/sales/recordings`.
6. A missing timing receipt, ambiguous CDR or mismatched call must not release audio.

Offline security regression (PBX and Firebase are stubbed):

```powershell
node --import tsx --import ./scripts/stub-server-only.mjs --import ./scripts/helpers/stub-recording-firebase.mjs --test scripts/test-sales-recordings.ts
```

History currently uses the existing paged lead API and per-lead plan API (up to 50 plans
per lead). Deleted leads/plans are omitted by those APIs. Larger archives will need a
dedicated paginated call-history endpoint before this becomes a full retention archive.

## Customer response transcripts

Apply Command Center's `scripts/add-sales-call-transcripts.sql` in Supabase before
deploying the new transcript paths. It creates a service-role-only table keyed by
the Sales call ID. This is separate from the outcome summary.

Deploy together:

- Bridge: `src/agents/sales/trade/transcript.mjs` (new), `src/server/bridge.mjs`.
- Command Center: `src/modules/sales/transcripts.ts` (new),
  `src/routes/ai/sales-trade-mcp.routes.ts`, `src/routes/sales/trade-sales.routes.ts`.
- Trade: `app/api/sales/transcripts/route.ts` (new), `components/sales/call-history.tsx`.

The bridge submits its existing recognised caller/Sophie transcript after hangup,
including customer hangup, to `/api/ai/mcp/sales/trade/transcript` using the call's
existing scoped token. Scope, lead, plan, call and phone are rechecked. This endpoint
is not exposed as a model tool. Repeated identical uploads are accepted; a different
payload for the same call is rejected. Limits: 500 turns, 4,000 characters per turn,
60,000 characters total. Three delivery attempts are made; a failure is logged without
speech content. A bridge crash before submission or prolonged backend outage can leave
the call without a saved transcript. No transcript is inferred from a call status.

After deploying, make a new Sales test call, hang up, then choose **View transcript**
under **Recordings & responses**. It defaults to customer speech; the checkbox adds
Sophie's generated text. Speech recognition can be inaccurate, and generated Sophie
text does not prove the prospect heard it. Existing recordings are not automatically
transcribed by this change. No new env variables are required.
