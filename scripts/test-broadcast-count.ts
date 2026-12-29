import assert from "node:assert/strict";
import test from "node:test";
import { fakeFirestore } from "./fake-firestore";

// The helper loaded with --import serves this as "@/lib/firebase/admin". No credentials or live data are used.
const fake = fakeFirestore();
(globalThis as { testDb?: unknown }).testDb = fake.db;

test("the badge count is the number of unread messages the list would show", async () => {
  const add = (id: string, data: Record<string, unknown>) =>
    fake.db.collection("admin_broadcasts").doc(id).set({ title: `Title ${id}`, body: "Body", active: true, createdAt: 1, ...data });
  await add("all-1", { audience: "all", platforms: { mobile: true } });
  await add("all-read", { audience: "all", platforms: { mobile: true } });
  await add("owners-1", { audience: "owners", platforms: { mobile: true } });
  await add("dismissed", { audience: "all", platforms: { mobile: true } });
  await add("web-only", { audience: "all", platforms: { admin: true } });
  await add("inactive", { audience: "all", platforms: { mobile: true }, active: false });
  await fake.db.collection("broadcast_user_state").doc("u1").set({ read: { "all-read": true }, dismissed: { dismissed: true } });

  const { countUnreadBroadcastsForUser, listBroadcastsForUser } = await import("../lib/broadcasts/server");
  for (const [uid, role] of [["u1", "owner"], ["u1", "staff"], ["u2", "owner"], ["u2", "staff"]] as const) {
    const listed = (await listBroadcastsForUser(uid, role, "mobile")).filter((item) => !item.read).length;
    assert.equal(await countUnreadBroadcastsForUser(uid, role, "mobile"), listed, `${uid} ${role}`);
  }
  assert.equal(await countUnreadBroadcastsForUser("u1", "owner", "mobile"), 2);
  assert.equal(await countUnreadBroadcastsForUser("u1", "staff", "mobile"), 1);
});
