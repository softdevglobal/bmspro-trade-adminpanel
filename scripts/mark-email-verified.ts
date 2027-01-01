import { adminAuth } from "../lib/firebase/admin";

async function main() {
  const email = process.argv[2];
  if (!email) throw new Error("nirangasoft@gmail.com");

  const user = await adminAuth.getUserByEmail(email);
  await adminAuth.updateUser(user.uid, { emailVerified: true });
  console.log(`Marked ${email} verified.`);
}

void main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});