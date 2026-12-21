import type {CareplusOutboxRecord} from './types';
// The delivery worker alone needs the full signed payload.
export function receiptSummary(row:CareplusOutboxRecord) {
  const {rawBody, ...summary} = row;
  return summary;
}
