exports.adminDb = new Proxy({}, {get() {throw new Error('Unexpected Firebase access in recording unit test');}});
