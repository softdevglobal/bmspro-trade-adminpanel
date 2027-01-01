/* eslint-disable @typescript-eslint/no-require-imports */
// The real Admin SDK pointed at the local emulators, for tests that need real queries and Storage.
const { initializeApp } = require("firebase-admin/app");
const { getAuth } = require("firebase-admin/auth");
const { getFirestore } = require("firebase-admin/firestore");
const bucket = "demo-bms-security-test.appspot.com";
const app = initializeApp({ projectId: "demo-bms-security-test", storageBucket: bucket });
exports.adminDb = getFirestore(app);
exports.adminAuth = getAuth(app);
exports.getStorageBucketName = () => bucket;
