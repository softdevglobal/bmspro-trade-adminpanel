"use client";

import { db } from "@/lib/firebase/client";
import {
  mapBookingDoc,
  sortBookingsNewestFirst,
} from "@/lib/bookings/map-booking-doc";
import { isMissingFirestoreIndex } from "@/lib/firebase/indexed-query";
import { JOBS_COLLECTION } from "@/lib/bookings/types";
import type { BookingDetail } from "@/lib/bookings/types";
import {
  collection,
  limit,
  onSnapshot,
  orderBy,
  query,
  where,
  type Query,
  type Unsubscribe,
} from "firebase/firestore";

export const BOOKING_LIST_LIMIT = 80;

export function subscribeBusinessBookings(
  businessId: string,
  onData: (bookings: BookingDetail[]) => void,
  onError?: (error: Error) => void,
): Unsubscribe {
  const jobs = query(
    collection(db, JOBS_COLLECTION),
    where("businessId", "==", businessId),
  );
  const listen = (q: Query, onFailure: (error: Error) => void) =>
    onSnapshot(
      q,
      (snapshot) => {
        const bookings = snapshot.docs.map((doc) =>
          mapBookingDoc(doc.id, doc.data() as Record<string, unknown>),
        );
        onData(sortBookingsNewestFirst(bookings));
      },
      onFailure,
    );

  // Order before limiting, or Firestore returns any 80 jobs rather than the newest.
  let unsubscribe = listen(
    query(jobs, orderBy("createdAt", "desc"), limit(BOOKING_LIST_LIMIT)),
    (error) => {
      // Until the index is deployed, keep the list working the old way.
      if (isMissingFirestoreIndex(error)) {
        unsubscribe = listen(query(jobs, limit(BOOKING_LIST_LIMIT)), (e) => onError?.(e));
      } else {
        onError?.(error);
      }
    },
  );
  return () => unsubscribe();
}
