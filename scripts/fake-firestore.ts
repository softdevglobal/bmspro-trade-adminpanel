/**
 * In-memory Firestore for unit tests, with only what Sophie's engine and email code use:
 * doc get/create/set, where/orderBy/limit queries, and transactions. Transactions run one at a
 * time and apply their writes at the end, like Firestore's serializable transactions.
 */

import assert from "node:assert/strict";

import { FieldValue, Timestamp, type Firestore, type DocumentSnapshot } from "firebase-admin/firestore";

export type Row = Record<string, unknown>;

export const millis = (value: unknown) => (value instanceof Timestamp ? value.toMillis() : value);

const DELETE = FieldValue.delete();
const isPlain = (value: unknown): value is Row =>
  !!value && typeof value === "object" && Object.getPrototypeOf(value) === Object.prototype;

/** Like Firestore's set(…, { merge: true }): nested maps merge, FieldValue.delete() removes a field. */
function deepMerge(target: Row, patch: Row): Row {
  const out: Row = { ...target };
  for (const [key, value] of Object.entries(patch)) {
    if (value instanceof FieldValue && value.isEqual(DELETE)) delete out[key];
    else if (isPlain(value) && isPlain(out[key])) out[key] = deepMerge(out[key] as Row, value);
    else out[key] = value;
  }
  return out;
}

/** `aiPackage` lists businesses that start with an active AI package, as the live rule now requires. */
export function fakeFirestore({ aiPackage = [] as string[], minutes = 1000 } = {}) {
  const tables = new Map<string, Map<string, Row>>();
  const versions = new Map<string, number>();
  const table = (name: string) => {
    if (!tables.has(name)) tables.set(name, new Map());
    return tables.get(name)!;
  };
  const snapshot = (collection: string, id: string): DocumentSnapshot => {
    const data = table(collection).get(id);
    return { id, ref: ref(collection, id), updateTime: Timestamp.fromMillis(versions.get(`${collection}/${id}`) ?? 0), exists: data !== undefined, get: (field: string) => data?.[field], data: () => (data ? { ...data } : undefined) } as unknown as DocumentSnapshot;
  };
  const write = (collection: string, id: string, data: Row, options?: { merge?: boolean }) => {
    versions.set(`${collection}/${id}`, (versions.get(`${collection}/${id}`) ?? 0) + 1);
    table(collection).set(id, options?.merge ? deepMerge(table(collection).get(id) ?? {}, data) : { ...data });
  };
  const ref = (collection: string, id: string) => ({
    path: `${collection}/${id}`,
    collectionName: collection,
    collection: (name: string): ReturnType<Firestore["collection"]> => collectionRef(`${collection}/${id}/${name}`) as unknown as ReturnType<Firestore["collection"]>,
    id,
    async get() { return snapshot(collection, id); },
    async create(data: Row) {
      if (table(collection).has(id)) throw Object.assign(new Error("Document already exists"), { code: 6 });
      write(collection, id, data);
    },
    async set(data: Row, options?: { merge?: boolean }) { write(collection, id, data, options); },
    async update(data: Row) {
      assert.ok(table(collection).has(id), "update of a missing document");
      write(collection, id, data, { merge: true });
    },
    async delete() { table(collection).delete(id); },
  });
  type Ref = ReturnType<typeof ref>;
  type Filter = [field: string, op: string, value: unknown];
  // A non-string field is FieldPath.documentId(): order by document id.
  type Order = { field: string | object; desc: boolean } | null;
  // `fields` is a select() projection: only those top-level fields are returned.
  // `after` is a startAfter() document id, in the query's order.
  const query = (collection: string, filters: Filter[], order: Order, max: number, fields: string[] | null = null, after: string | null = null) => ({
    where: (field: string, op: string, value: unknown) => query(collection, [...filters, [field, op, value]], order, max, fields, after),
    orderBy: (field: string | object, direction?: "asc" | "desc") => query(collection, filters, { field, desc: direction === "desc" }, max, fields, after),
    limit: (n: number) => query(collection, filters, order, n, fields, after),
    select: (...names: string[]) => query(collection, filters, order, max, names, after),
    startAfter: (snapshot: { id: string }) => query(collection, filters, order, max, fields, snapshot.id),
    aggregate(spec: Record<string, { aggregateType: string; _field?: string }>) {
      const all = query(collection, filters, order, max);
      return { async get() {
        const { docs } = await all.get();
        return { data: () => Object.fromEntries(Object.entries(spec).map(([key, { aggregateType, _field }]) => [key,
          aggregateType === "count" ? docs.length : docs.reduce((sum, doc) => sum + Number(doc.data()[_field!] ?? 0), 0)])) };
      } };
    },
    count() {
      const all = query(collection, filters, order, max);
      return { async get() { const { docs } = await all.get(); return { data: () => ({ count: docs.length }) }; } };
    },
    async get() {
      const rows = [...table(collection)].filter(([, row]) => filters.every(([field, op, value]) => {
        // Like Firestore, a dotted name reads into nested maps ("remedy.revisitJobId").
        const left = millis(field.includes(".") ? field.split(".").reduce<unknown>((value, key) => (value && typeof value === "object" ? (value as Row)[key] : undefined), row) : row[field]);
        const right = millis(value);
        if (op === "==") return left === right;
        if (op === "in") return Array.isArray(value) && value.includes(left);
        if (op === "<") return typeof left === "number" && left < (right as number);
        if (op === ">") return typeof left === "number" && left > (right as number);
        if (op === ">=") return typeof left === "number" && left >= (right as number);
        throw new Error(`Unsupported operator ${op}`);
      }));
      if (order && typeof order.field !== "string") {
        rows.sort(([a], [b]) => (order.desc ? b.localeCompare(a) : a.localeCompare(b)));
      } else if (order) {
        const value = (row: Row) => millis(row[order.field as string]) as number;
        rows.sort(([, a], [, b]) => (order.desc ? value(b) - value(a) : value(a) - value(b)));
      }
      if (after !== null) rows.splice(0, rows.findIndex(([id]) => id === after) + 1);
      const project = (row: Row) => (fields ? Object.fromEntries(fields.filter((field) => row[field] !== undefined).map((field) => [field, row[field]])) : { ...row });
      return { size: Math.min(rows.length, max), empty: rows.length === 0 || max === 0, docs: rows.slice(0, max).map(([id, row]) => ({ id, ref: ref(collection, id), data: () => project(row) })) };
    },
  });
  let queue: Promise<unknown> = Promise.resolve();
  let nextId = 0;
  const collectionRef = (name: string) => ({
    doc: (id = `auto-${++nextId}`) => ref(name, id),
    where: (field: string, op: string, value: unknown) => query(name, [], null, Infinity).where(field, op, value),
    orderBy: (field: string | object, direction?: "asc" | "desc") => query(name, [], null, Infinity).orderBy(field, direction),
    get: () => query(name, [], null, Infinity).get(),
    limit: (n: number) => query(name, [], null, n),
    count: () => query(name, [], null, Infinity).count(),
    // Like Firestore, also lists documents that only hold subcollections.
    async listDocuments() {
      const prefix = `${name}/`;
      const ids = new Set(table(name).keys());
      for (const other of tables.keys()) if (other.startsWith(prefix)) ids.add(other.slice(prefix.length).split("/")[0]);
      return [...ids].map(id => ref(name, id));
    },
    select: (...fields: string[]) => ({
      async get() {
        const result = await query(name, [], null, Infinity).get();
        return { ...result, docs: result.docs.map(doc => ({ ...doc, data: () => Object.fromEntries(fields.filter(field => doc.data()[field] !== undefined).map(field => [field, doc.data()[field]])) })) };
      },
    }),
  });
  const db = {
    batch() {
      const writes: (() => void)[] = [];
      return {
        set: (target: Ref, data: Row, options?: { merge?: boolean }) => { writes.push(() => write(target.collectionName, target.id, data, options)); },
        delete: (target: Ref) => { writes.push(() => { table(target.collectionName).delete(target.id); }); },
        async commit() { for (const apply of writes) apply(); },
      };
    },
    collection: collectionRef,
    getAll: (...refs: Ref[]) => Promise.all(refs.map(target => target.get())),
    runTransaction<T>(run: (tx: unknown) => Promise<T>): Promise<T> {
      const result = queue.then(async () => {
        const writes: (() => void)[] = [];
        const tx = {
          // A transaction can read one document or a whole query.
          get: async (target: Ref) => target.id === undefined ? (target as unknown as { get(): Promise<unknown> }).get() : snapshot(target.collectionName, target.id),
          create: (target: Ref, data: Row) => {
            assert.ok(!table(target.collectionName).has(target.id), "create of an existing document");
            writes.push(() => write(target.collectionName, target.id, data));
          },
          update: (target: Ref, patch: Row) => writes.push(() => {
            assert.ok(table(target.collectionName).has(target.id), "update of a missing document");
            write(target.collectionName, target.id, patch, { merge: true });
          }),
          set: (target: Ref, data: Row, options?: { merge?: boolean }) =>
            writes.push(() => write(target.collectionName, target.id, data, options)),
          delete: (target: Ref) => writes.push(() => { table(target.collectionName).delete(target.id); }),
        };
        const value = await run(tx);
        for (const apply of writes) apply();
        return value;
      });
      queue = result.catch(() => undefined);
      return result;
    },
  };
  for (const id of aiPackage) {
    table("businesses").set(id, { isActive: true });
    table("ai_usage_accounts").set(id, { packageEnrollment: { package: { id: "test-ai", minutes }, period: { start: 0, end: Number.MAX_SAFE_INTEGER } } });
  }
  return { db: db as unknown as Firestore, table };
}
